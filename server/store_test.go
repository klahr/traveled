package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return s
}

func TestCreateLoadSaveRoundTrip(t *testing.T) {
	s := newTestStore(t)

	code, err := s.Create()
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if len(code) != 32 {
		t.Errorf("code length %d, want 32", len(code))
	}

	state := []byte(`{"home":"SE","trips":[]}`)
	if _, err := s.Save(code, state); err != nil {
		t.Fatalf("Save: %v", err)
	}
	raw, err := s.Load(code)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	if string(env.State) != string(state) {
		t.Errorf("state round-tripped as %s, want %s", env.State, state)
	}
	if env.UpdatedAt <= 0 {
		t.Error("UpdatedAt must be stamped server-side")
	}
}

// TestCodeIsCaseAndSeparatorInsensitive — the UI shows the code in 4-char groups
// and users paste it back that way.
func TestCodeIsCaseAndSeparatorInsensitive(t *testing.T) {
	s := newTestStore(t)
	code, _ := s.Create()

	grouped := strings.ToLower(code[:4] + "-" + code[4:8] + "-" + code[8:])
	if _, err := s.Load(grouped); err != nil {
		t.Errorf("Load with grouped/lowercased code failed: %v", err)
	}
}

// TestSaveRefusesUnknownCode is what makes the store closed: only codes the
// server minted are writable, so a guessed code can't create an account.
func TestSaveRefusesUnknownCode(t *testing.T) {
	s := newTestStore(t)
	if _, err := s.Save("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", []byte(`{}`)); err != ErrNotFound {
		t.Errorf("Save with unminted code = %v, want ErrNotFound", err)
	}
	if _, err := s.Load("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"); err != ErrNotFound {
		t.Errorf("Load with unminted code = %v, want ErrNotFound", err)
	}
}

func TestAccountCountTracksCreates(t *testing.T) {
	s := newTestStore(t)
	if got := s.Accounts(); got != 0 {
		t.Fatalf("fresh store has %d accounts, want 0", got)
	}
	for i := 1; i <= 3; i++ {
		if _, err := s.Create(); err != nil {
			t.Fatalf("Create %d: %v", i, err)
		}
		if got := s.Accounts(); got != i {
			t.Errorf("after %d creates Accounts() = %d", i, got)
		}
	}
}

// TestAccountCountSurvivesReopen — the cap is only meaningful if the count is
// rebuilt from disk on restart rather than starting at zero.
func TestAccountCountSurvivesReopen(t *testing.T) {
	dir := t.TempDir()
	s1, _ := NewStore(dir)
	for i := 0; i < 4; i++ {
		s1.Create()
	}
	s2, err := NewStore(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	if got := s2.Accounts(); got != 4 {
		t.Errorf("reopened store counted %d accounts, want 4", got)
	}
}

func TestCreateRefusesAtCapacity(t *testing.T) {
	s := newTestStore(t)
	s.mu.Lock()
	s.accounts = maxAccounts
	s.mu.Unlock()

	if _, err := s.Create(); err != ErrAtCapacity {
		t.Errorf("Create at capacity = %v, want ErrAtCapacity", err)
	}
}

// ── Pruning ─────────────────────────────────────────────────────────────

// writeAged plants an account file directly with a chosen state and timestamp.
func writeAged(t *testing.T, s *Store, code string, state string, updatedAt int64) {
	t.Helper()
	env, err := json.Marshal(Envelope{UpdatedAt: updatedAt, State: json.RawMessage(state)})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if err := atomicWrite(s.path(code), env); err != nil {
		t.Fatalf("write: %v", err)
	}
}

// TestPruneNeverTouchesAccountsWithRealState is the safety property that matters
// most in this file. A recovery code is the only way back into an account and
// there is no reset flow, so pruning real trips would be unrecoverable data
// loss. Age alone must never be grounds for deletion.
func TestPruneNeverTouchesAccountsWithRealState(t *testing.T) {
	s := newTestStore(t)
	const ancient = 1 // effectively 1970, far past any TTL
	realCode := "REALREALREALREALREALREALREALREAL"
	writeAged(t, s, realCode, `{"home":"SE","trips":[{"code":"JP","days":21}]}`, ancient)

	if _, _, err := s.Prune(); err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if _, err := s.Load(realCode); err != nil {
		t.Fatalf("Prune deleted an ancient account that held real trips: %v", err)
	}
}

func TestPruneRemovesAgedEmptyAccounts(t *testing.T) {
	s := newTestStore(t)
	emptyOld := "EMPTYOLDEMPTYOLDEMPTYOLDEMPTYOLD"
	writeAged(t, s, emptyOld, `{}`, 1)

	// A freshly minted (also empty) account must survive — the user may be
	// mid-flow, about to save their first trip.
	fresh, _ := s.Create()

	accounts, _, err := s.Prune()
	if err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if accounts != 1 {
		t.Errorf("pruned %d accounts, want 1", accounts)
	}
	if _, err := s.Load(emptyOld); err != ErrNotFound {
		t.Error("aged empty account should have been pruned")
	}
	if _, err := s.Load(fresh); err != nil {
		t.Errorf("freshly created account was pruned: %v", err)
	}
	if got := s.Accounts(); got != 1 {
		t.Errorf("Accounts() = %d after prune, want 1", got)
	}
}

func TestPruneRemovesOrphanedShares(t *testing.T) {
	s := newTestStore(t)
	code, _ := s.Create()
	s.Save(code, []byte(`{"home":"SE","trips":[]}`))

	keep, err := s.CreateShare(code)
	if err != nil {
		t.Fatalf("CreateShare: %v", err)
	}

	// A share mapping pointing at an account that no longer exists.
	orphan := "ORPHANORPHANORPHANORPHANORPHANOR"
	mapping, _ := json.Marshal(shareMapping{Account: codeHash("GONEGONEGONEGONEGONEGONEGONEGONE")})
	if err := atomicWrite(s.sharePath(orphan), mapping); err != nil {
		t.Fatalf("write orphan share: %v", err)
	}

	_, shares, err := s.Prune()
	if err != nil {
		t.Fatalf("Prune: %v", err)
	}
	if shares != 1 {
		t.Errorf("pruned %d shares, want 1", shares)
	}
	if _, err := s.LoadShared(keep); err != nil {
		t.Errorf("live share was pruned: %v", err)
	}
	if _, err := s.LoadShared(orphan); err != ErrNotFound {
		t.Error("orphaned share should have been pruned")
	}
}

// ── Sharing ─────────────────────────────────────────────────────────────

// TestShareTokenIsNotTheRecoveryCode — a public link must never be usable to
// write, and must not reveal the credential.
func TestShareTokenIsNotTheRecoveryCode(t *testing.T) {
	s := newTestStore(t)
	code, _ := s.Create()
	s.Save(code, []byte(`{"home":"SE","trips":[]}`))

	token, err := s.CreateShare(code)
	if err != nil {
		t.Fatalf("CreateShare: %v", err)
	}
	if normalizeCode(token) == normalizeCode(code) {
		t.Fatal("share token equals the recovery code")
	}
	// The token must not be writable as a code.
	if _, err := s.Save(token, []byte(`{"hacked":true}`)); err != ErrNotFound {
		t.Errorf("share token was accepted as a recovery code: %v", err)
	}
}

func TestRevokeShareRequiresOwningCode(t *testing.T) {
	s := newTestStore(t)
	owner, _ := s.Create()
	s.Save(owner, []byte(`{}`))
	other, _ := s.Create()
	s.Save(other, []byte(`{}`))

	token, _ := s.CreateShare(owner)
	if err := s.RevokeShare(other, token); err != ErrNotFound {
		t.Errorf("a different account revoked someone else's share: %v", err)
	}
	if _, err := s.LoadShared(token); err != nil {
		t.Errorf("share was removed by a non-owner: %v", err)
	}
	if err := s.RevokeShare(owner, token); err != nil {
		t.Errorf("owner could not revoke own share: %v", err)
	}
}

func TestCreateShareRequiresExistingAccount(t *testing.T) {
	s := newTestStore(t)
	if _, err := s.CreateShare("NOSUCHNOSUCHNOSUCHNOSUCHNOSUCHNO"); err != ErrNotFound {
		t.Errorf("CreateShare for unknown account = %v, want ErrNotFound", err)
	}
}

// TestStoredFilesAreNotWorldReadable — the store holds user travel logs.
func TestStoredFilesAreNotWorldReadable(t *testing.T) {
	dir := t.TempDir()
	s, _ := NewStore(dir)
	code, _ := s.Create()
	s.Save(code, []byte(`{"home":"SE","trips":[]}`))

	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		info, err := os.Stat(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		if perm := info.Mode().Perm(); perm&0o077 != 0 {
			t.Errorf("%s has mode %#o; group/other must have no access", e.Name(), perm)
		}
	}
}

// TestCodeHashIsNotReversible documents that the code itself is never stored —
// the filename is a hash, so a filesystem read does not yield credentials.
func TestCodeHashIsNotReversible(t *testing.T) {
	s := newTestStore(t)
	code, _ := s.Create()
	entries, _ := os.ReadDir(s.dir)
	for _, e := range entries {
		if strings.Contains(strings.ToUpper(e.Name()), normalizeCode(code)) {
			t.Fatalf("filename %q contains the recovery code", e.Name())
		}
	}
}
