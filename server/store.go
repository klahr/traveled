package main

// Anonymous account storage.
//
// An "account" is nothing but a high-entropy random recovery code. We store the
// user's saved state (an opaque JSON blob — their home country and trips) in a
// file named after the SHA-256 hash of that code. We never store the code
// itself, and we deliberately store NO personal data: no email, no password, no
// name. Losing the code means losing access — there is nothing to recover it
// with, by design.
//
// The backing store is a directory of files guarded by a process-wide mutex,
// with atomic writes (temp file + rename). This keeps the server a single
// self-contained binary with no external database.

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Envelope is the on-disk shape: the opaque client state blob plus a
// server-stamped modification time (unix milliseconds). The timestamp is
// authoritative — set from the server clock on every write — so devices can
// decide whether their local copy is stale without trusting client clocks.
type Envelope struct {
	UpdatedAt int64           `json:"updatedAt"`
	State     json.RawMessage `json:"state"`
}

func nowMillis() int64 { return time.Now().UnixMilli() }

func wrap(updatedAt int64, state []byte) ([]byte, error) {
	if len(state) == 0 {
		state = []byte("{}")
	}
	return json.Marshal(Envelope{UpdatedAt: updatedAt, State: json.RawMessage(state)})
}

// ErrNotFound is returned when no account exists for a given code.
var ErrNotFound = errors.New("account not found")

// maxStateBytes caps a stored state blob. Trip logs are tiny; this is purely a
// guard against a client (or attacker with a valid code) filling the disk.
const maxStateBytes = 256 * 1024

type Store struct {
	dir string
	mu  sync.RWMutex
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Store{dir: dir}, nil
}

// normalizeCode strips separators and upper-cases, so a code pasted with the
// display grouping ("ABCD-EF12-…") hashes the same as the canonical form.
func normalizeCode(code string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(code) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var codeEncoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// newCode returns a fresh 160-bit recovery code as 32 base32 characters.
func newCode() (string, error) {
	b := make([]byte, 20)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return codeEncoding.EncodeToString(b), nil
}

// codeHash is the canonical account identifier: SHA-256 of the normalized code,
// hex-encoded (64 chars). Account state lives at "<codeHash>.json".
func codeHash(code string) string {
	sum := sha256.Sum256([]byte(normalizeCode(code)))
	return hex.EncodeToString(sum[:])
}

func (s *Store) path(code string) string {
	return filepath.Join(s.dir, codeHash(code)+".json")
}

func (s *Store) accountPathByHash(h string) string {
	return filepath.Join(s.dir, h+".json")
}

// sharePath is where a public read-only share token maps to an account.
func (s *Store) sharePath(token string) string {
	sum := sha256.Sum256([]byte(normalizeCode(token)))
	return filepath.Join(s.dir, "share-"+hex.EncodeToString(sum[:])+".json")
}

// shareMapping records which account a share token grants read access to.
type shareMapping struct {
	Account string `json:"account"` // codeHash of the shared account
}

func isHex64(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, r := range s {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			return false
		}
	}
	return true
}

// CreateShare mints a read-only share token for the caller's account. The token
// is unrelated to the recovery code — it grants read access only and can be
// revoked without affecting the account.
func (s *Store) CreateShare(code string) (string, error) {
	token, err := newCode()
	if err != nil {
		return "", err
	}
	mapping, err := json.Marshal(shareMapping{Account: codeHash(code)})
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := os.Stat(s.path(code)); errors.Is(err, os.ErrNotExist) {
		return "", ErrNotFound
	}
	if err := atomicWrite(s.sharePath(token), mapping); err != nil {
		return "", err
	}
	return token, nil
}

// LoadShared returns the account envelope a share token points to. It never
// exposes the recovery code — only the stored state.
func (s *Store) LoadShared(token string) ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	raw, err := os.ReadFile(s.sharePath(token))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var m shareMapping
	if err := json.Unmarshal(raw, &m); err != nil || !isHex64(m.Account) {
		return nil, ErrNotFound
	}
	data, err := os.ReadFile(s.accountPathByHash(m.Account))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return data, err
}

// RevokeShare deletes a share token. Only the owning account (proved by its
// recovery code) may revoke it.
func (s *Store) RevokeShare(code, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.sharePath(token)
	raw, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	var m shareMapping
	if err := json.Unmarshal(raw, &m); err != nil || m.Account != codeHash(code) {
		return ErrNotFound
	}
	return os.Remove(p)
}

// Create mints a new account with empty state and returns its recovery code.
func (s *Store) Create() (string, error) {
	code, err := newCode()
	if err != nil {
		return "", err
	}
	env, err := wrap(nowMillis(), nil)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := atomicWrite(s.path(code), env); err != nil {
		return "", err
	}
	return code, nil
}

// Load returns the stored envelope (state + updatedAt) for a code, or
// ErrNotFound.
func (s *Store) Load(code string) ([]byte, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	data, err := os.ReadFile(s.path(code))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return data, err
}

// Save overwrites the state for an existing account, stamping a fresh
// server-side updatedAt which it returns. It refuses to create a new file, so
// only codes minted via Create are writable.
func (s *Store) Save(code string, state []byte) (int64, error) {
	now := nowMillis()
	env, err := wrap(now, state)
	if err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.path(code)
	if _, err := os.Stat(p); errors.Is(err, os.ErrNotExist) {
		return 0, ErrNotFound
	}
	if err := atomicWrite(p, env); err != nil {
		return 0, err
	}
	return now, nil
}

func atomicWrite(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
