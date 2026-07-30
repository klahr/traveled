// Command server exposes the Kultur-Rese-Index (KRI) cultural-distance API.
//
// It loads Hofstede + World Values Survey dimensions for ~195 countries from an
// embedded JSON file and, on request, computes the normalized Euclidean cultural
// distance of every country relative to a chosen "home" country.
package main

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// dimensions.json is embedded at build time so the binary is fully
// self-contained and does not depend on the working directory at runtime.
//
//go:embed cultural_dimensions.json
var embeddedData embed.FS

const dataFile = "cultural_dimensions.json"

// The eight cultural dimensions each range 0..100.
const (
	numDimensions = 8
	maxDimValue   = 100.0
	cdScale       = 100.0 // maps distance into a clean 0 .. 100 range
)

// theoreticalMaxDistance is the corner-to-corner distance of the 8-cube: the
// distance between a country scoring 0 on every dimension and one scoring 100
// on every dimension. No real culture pair comes near it, so it is used only as
// a safe fallback when the empirical maximum can't be computed (see server).
var theoreticalMaxDistance = math.Sqrt(numDimensions * maxDimValue * maxDimValue)

// maxPairwiseDistance returns the largest Euclidean distance between any two
// countries in the set. Normalizing against this empirical maximum — rather
// than the theoretical corner-to-corner distance, which no real pair
// approaches — makes the most dissimilar cultures on record read as a full 100,
// so the 0..100 scale spans its actual range instead of only its bottom half.
// It is computed once at startup and stays correct if the data set changes.
func maxPairwiseDistance(countries map[string]Dimensions) float64 {
	vecs := make([][numDimensions]float64, 0, len(countries))
	for _, d := range countries {
		vecs = append(vecs, d.vector())
	}
	var max float64
	for i := 0; i < len(vecs); i++ {
		for j := i + 1; j < len(vecs); j++ {
			var sumSq float64
			for k := 0; k < numDimensions; k++ {
				diff := vecs[i][k] - vecs[j][k]
				sumSq += diff * diff
			}
			if d := math.Sqrt(sumSq); d > max {
				max = d
			}
		}
	}
	return max
}

// Dimensions holds the raw cultural scores for one country.
type Dimensions struct {
	Country string `json:"country"`
	PDI     int    `json:"pdi"`
	IDV     int    `json:"idv"`
	MAS     int    `json:"mas"`
	UAI     int    `json:"uai"`
	LTO     int    `json:"lto"`
	IND     int    `json:"ind"`
	SEC     int    `json:"sec"`
	EXP     int    `json:"exp"`
}

// vector returns the dimension values as an ordered slice for distance math.
func (d Dimensions) vector() [numDimensions]float64 {
	return [numDimensions]float64{
		float64(d.PDI), float64(d.IDV), float64(d.MAS), float64(d.UAI),
		float64(d.LTO), float64(d.IND), float64(d.SEC), float64(d.EXP),
	}
}

// CountryResult is the API shape returned per country: raw dimensions plus the
// computed cultural distance relative to the requested home country.
type CountryResult struct {
	Code    string  `json:"code"`
	Country string  `json:"country"`
	CD      float64 `json:"cd"`
	PDI     int     `json:"pdi"`
	IDV     int     `json:"idv"`
	MAS     int     `json:"mas"`
	UAI     int     `json:"uai"`
	LTO     int     `json:"lto"`
	IND     int     `json:"ind"`
	SEC     int     `json:"sec"`
	EXP     int     `json:"exp"`
}

const defaultHome = "SE"

// centroidHome is a synthetic home code that measures cultural distance from the
// data set's centroid (the mean cultural profile) rather than from any real
// country. It gives head-to-head comparisons a neutral, order-independent basis:
// both logs are scored from the same centre, so the verdict no longer depends on
// whose home happens to be culturally isolated (and thus which side is listed
// first). It is not a real ISO code and never appears in the returned list.
const centroidHome = "CENTROID"

type server struct {
	countries   map[string]Dimensions
	maxDistance float64                // empirical max pairwise distance, the CD normalizer
	centroid    [numDimensions]float64 // mean cultural profile; basis for centroidHome
	store       *Store                 // anonymous account storage; nil disables account endpoints

	// Cached /api/countries responses, keyed by home code. The data set is
	// embedded and immutable, so a given home always produces byte-identical
	// JSON — recomputing 196 distances, sorting, and re-marshalling ~23 KB on
	// every request was pure waste. Filled lazily: there are only 197 possible
	// keys, but most deployments will only ever see a handful.
	respMu    sync.RWMutex
	respCache map[string]*cachedResponse
}

// cachedResponse is a pre-marshalled country payload and its strong ETag.
type cachedResponse struct {
	body []byte
	etag string
}

func main() {
	raw, err := embeddedData.ReadFile(dataFile)
	if err != nil {
		log.Fatalf("reading embedded %s: %v", dataFile, err)
	}

	var countries map[string]Dimensions
	if err := json.Unmarshal(raw, &countries); err != nil {
		log.Fatalf("parsing %s: %v", dataFile, err)
	}
	if len(countries) == 0 {
		log.Fatalf("%s contained no countries", dataFile)
	}
	if _, ok := countries[defaultHome]; !ok {
		log.Fatalf("default home country %q missing from data set", defaultHome)
	}

	// Integrity checks (see dataset.go). Malformed entries are fatal — they
	// would corrupt every distance that touches them. The duplicate-vector
	// backlog is logged loudly but tolerated; the test suite is what stops it
	// growing.
	dataErrs, dataWarnings := validateDataset(countries)
	for _, w := range dataWarnings {
		log.Printf("data warning: %s", w)
	}
	if len(dataErrs) > 0 {
		for _, e := range dataErrs {
			log.Printf("data error: %v", e)
		}
		log.Fatalf("%s failed validation with %d error(s)", dataFile, len(dataErrs))
	}
	log.Printf("loaded %d countries from %s (%d duplicate-vector group(s) outstanding)",
		len(countries), dataFile, len(dataWarnings))

	maxDistance := maxPairwiseDistance(countries)
	if maxDistance <= 0 {
		// Fewer than two distinct countries; fall back so we never divide by 0.
		maxDistance = theoreticalMaxDistance
	}
	log.Printf("cultural-distance normalizer (empirical max pairwise distance): %.1f", maxDistance)

	srv := &server{
		countries:   countries,
		maxDistance: maxDistance,
		centroid:    culturalCentroid(countries),
	}

	// Optional anonymous-account storage for saving progress across devices.
	// If the data directory can't be prepared, the app still runs — the account
	// endpoints just report themselves unavailable.
	dataDir := os.Getenv("DATA_DIR")
	if dataDir == "" {
		dataDir = "./data"
	}
	if store, err := NewStore(dataDir); err != nil {
		log.Printf("account storage disabled (%v)", err)
	} else {
		srv.store = store
		log.Printf("account storage ready at %s (%d accounts)", dataDir, store.Accounts())
		// Sweep abandoned accounts on startup and daily thereafter. Only
		// never-written-to accounts past emptyAccountTTL are removed; accounts
		// holding real trips are never touched (see Store.Prune).
		go func() {
			for {
				if a, sh, err := store.Prune(); err != nil {
					log.Printf("prune failed: %v", err)
				} else if a > 0 || sh > 0 {
					log.Printf("pruned %d empty account(s) and %d orphaned share(s)", a, sh)
				}
				time.Sleep(24 * time.Hour)
			}
		}()
	}

	// Rate limits for the endpoints that create server-side state. Minting is
	// unauthenticated by design, so these are what keep it from being an open
	// file-creation primitive (see ratelimit.go). The allowances are far above
	// what a real person does — you create one account and one share link — and
	// the burst keeps a normal back-to-back "save my progress, then share it"
	// flow from ever seeing a 429.
	mintLimiter := NewLimiter(10, 5)     // POST /api/account, POST/DELETE /api/share
	stateLimiter := NewLimiter(1200, 60) // GET/PUT /api/state, GET /api/shared/…

	mux := http.NewServeMux()
	mux.HandleFunc("/api/countries", srv.handleCountries)
	mux.HandleFunc("/api/health", srv.handleHealth)
	mux.HandleFunc("/api/account", limited(mintLimiter, srv.handleAccount))
	mux.HandleFunc("/api/state", limited(stateLimiter, srv.handleState))
	mux.HandleFunc("/api/share", limited(mintLimiter, srv.handleShare))
	mux.HandleFunc("/api/shared/", limited(stateLimiter, srv.handleShared))

	// Optionally serve the built frontend from the same origin. Point
	// STATIC_DIR at the client's production build (e.g. ../client/dist) to
	// serve the whole app — API and UI — from one port. This makes the server
	// trivial to place behind a reverse proxy: no CORS, no second process.
	staticDir := os.Getenv("STATIC_DIR")
	if staticDir == "" && dirHasIndex("../client/dist") {
		staticDir = "../client/dist"
	}
	if staticDir != "" {
		if !dirHasIndex(staticDir) {
			log.Printf("STATIC_DIR %q has no index.html; serving API only", staticDir)
		} else {
			log.Printf("serving frontend from %s", staticDir)
			mux.Handle("/", spaHandler(staticDir))
		}
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	addr := ":" + port
	log.Printf("KRI server listening on %s", addr)
	origins := allowedOrigins()
	if len(origins) == 0 {
		log.Printf("cross-origin access disabled (set ALLOWED_ORIGIN to enable)")
	} else {
		log.Printf("cross-origin access allowed for: %s", strings.Join(origins, ", "))
	}

	handler := withSecurityHeaders(withCORS(origins, withGzip(mux)))
	if err := http.ListenAndServe(addr, handler); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

// euclid is the Euclidean distance between two dimension vectors.
func euclid(a, b [numDimensions]float64) float64 {
	var sumSq float64
	for i := 0; i < numDimensions; i++ {
		diff := a[i] - b[i]
		sumSq += diff * diff
	}
	return math.Sqrt(sumSq)
}

// normalizedCD scales a raw Euclidean distance into the 0..100 range and rounds
// to one decimal. It normalizes against the empirical maximum distance in the
// data set, so the most dissimilar pair on record reads as ~100.
func (s *server) normalizedCD(rawDist float64) float64 {
	cd := (rawDist / s.maxDistance) * cdScale
	return math.Round(cd*10) / 10
}

// culturalCentroid returns the mean dimension vector across all countries — the
// data set's average cultural profile. It backs centroidHome, giving comparisons
// a home-independent reference point (see centroidHome). Computed once at
// startup and stays correct if the data set changes.
func culturalCentroid(countries map[string]Dimensions) [numDimensions]float64 {
	var sum [numDimensions]float64
	for _, d := range countries {
		v := d.vector()
		for k := 0; k < numDimensions; k++ {
			sum[k] += v[k]
		}
	}
	var c [numDimensions]float64
	n := float64(len(countries))
	if n == 0 {
		return c
	}
	for k := 0; k < numDimensions; k++ {
		c[k] = sum[k] / n
	}
	return c
}

func (s *server) handleCountries(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "only GET is supported")
		return
	}

	home := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("home")))
	if home == "" {
		home = defaultHome
	}

	cached, err := s.countriesResponse(home)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	// The payload for a given home never changes while this binary runs, so a
	// returning client can revalidate for free instead of re-downloading ~23 KB.
	w.Header().Set("ETag", cached.etag)
	w.Header().Set("Cache-Control", "public, max-age=3600, must-revalidate")
	if match := r.Header.Get("If-None-Match"); match != "" && etagMatches(match, cached.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(cached.body)))
	w.WriteHeader(http.StatusOK)
	w.Write(cached.body)
}

// countriesResponse returns the cached payload for a home code, computing and
// storing it on first use. The error is a user-facing message for an unknown
// home code.
func (s *server) countriesResponse(home string) (*cachedResponse, error) {
	s.respMu.RLock()
	hit := s.respCache[home]
	s.respMu.RUnlock()
	if hit != nil {
		return hit, nil
	}

	// Resolve the reference point: a real country's profile, or — for the
	// synthetic centroidHome — the data set's mean profile (see centroidHome).
	var homeVec [numDimensions]float64
	var homeName string
	if home == centroidHome {
		homeVec = s.centroid
		homeName = "the cultural centroid"
	} else if homeDims, ok := s.countries[home]; ok {
		homeVec = homeDims.vector()
		homeName = homeDims.Country
	} else {
		return nil, fmt.Errorf("unknown home country code %q", home)
	}

	results := make([]CountryResult, 0, len(s.countries))
	for code, dims := range s.countries {
		results = append(results, CountryResult{
			Code:    code,
			Country: dims.Country,
			CD:      s.normalizedCD(euclid(dims.vector(), homeVec)),
			PDI:     dims.PDI,
			IDV:     dims.IDV,
			MAS:     dims.MAS,
			UAI:     dims.UAI,
			LTO:     dims.LTO,
			IND:     dims.IND,
			SEC:     dims.SEC,
			EXP:     dims.EXP,
		})
	}

	// Sort alphabetically by country name (locale-agnostic, stable).
	sort.Slice(results, func(i, j int) bool {
		if results[i].Country == results[j].Country {
			return results[i].Code < results[j].Code
		}
		return results[i].Country < results[j].Country
	})

	body, err := json.Marshal(map[string]any{
		"home":      home,
		"homeName":  homeName,
		"count":     len(results),
		"countries": results,
	})
	if err != nil {
		// Can't happen with these types, but never cache a partial payload.
		return nil, fmt.Errorf("could not encode country data")
	}

	sum := sha256.Sum256(body)
	entry := &cachedResponse{body: body, etag: `"` + hex.EncodeToString(sum[:16]) + `"`}

	s.respMu.Lock()
	if s.respCache == nil {
		s.respCache = make(map[string]*cachedResponse, 8)
	}
	// A concurrent request may have filled this slot; either value is identical,
	// so keep whichever landed first for pointer stability.
	if existing := s.respCache[home]; existing != nil {
		entry = existing
	} else {
		s.respCache[home] = entry
	}
	s.respMu.Unlock()

	return entry, nil
}

// etagMatches reports whether an If-None-Match header lists the given ETag. It
// accepts the "*" wildcard, a comma-separated list, and the "W/" weak prefix.
func etagMatches(header, etag string) bool {
	header = strings.TrimSpace(header)
	if header == "*" {
		return true
	}
	for _, candidate := range strings.Split(header, ",") {
		c := strings.TrimSpace(candidate)
		c = strings.TrimPrefix(c, "W/")
		if c == etag {
			return true
		}
	}
	return false
}

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	payload := map[string]any{
		"status":    "ok",
		"countries": len(s.countries),
		"accounts":  s.store != nil,
	}
	if s.store != nil {
		payload["accountCount"] = s.store.Accounts()
	}
	writeJSON(w, http.StatusOK, payload)
}

// bearerCode extracts and normalizes the recovery code from the Authorization
// header ("Bearer <code>"). Empty string means no/invalid credential.
func bearerCode(r *http.Request) string {
	const prefix = "Bearer "
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, prefix) {
		return ""
	}
	return normalizeCode(strings.TrimPrefix(h, prefix))
}

// handleAccount mints a new anonymous account and returns its recovery code.
// No personal data is required or stored — the code is the entire identity.
func (s *server) handleAccount(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "account storage is not enabled")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "only POST is supported")
		return
	}
	code, err := s.store.Create()
	if err == ErrAtCapacity {
		log.Printf("account creation refused: store at capacity (%d)", maxAccounts)
		writeError(w, http.StatusServiceUnavailable,
			"the server is not accepting new accounts right now")
		return
	}
	if err != nil {
		log.Printf("creating account: %v", err)
		writeError(w, http.StatusInternalServerError, "could not create account")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"code": code})
}

// handleState loads (GET) or saves (PUT) the state blob for the account
// identified by the recovery code in the Authorization header. The blob is
// opaque to the server; it is only checked for size and JSON validity.
func (s *server) handleState(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "account storage is not enabled")
		return
	}
	code := bearerCode(r)
	if code == "" {
		writeError(w, http.StatusUnauthorized, "missing recovery code")
		return
	}

	switch r.Method {
	case http.MethodGet:
		data, err := s.store.Load(code)
		if err == ErrNotFound {
			writeError(w, http.StatusNotFound, "no saved progress for that code")
			return
		}
		if err != nil {
			log.Printf("loading state: %v", err)
			writeError(w, http.StatusInternalServerError, "could not load progress")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Write(data)

	case http.MethodPut:
		body, err := io.ReadAll(io.LimitReader(r.Body, maxStateBytes+1))
		if err != nil {
			writeError(w, http.StatusBadRequest, "could not read request body")
			return
		}
		if len(body) > maxStateBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "saved progress is too large")
			return
		}
		if !json.Valid(body) {
			writeError(w, http.StatusBadRequest, "body must be valid JSON")
			return
		}
		updatedAt, err := s.store.Save(code, body)
		if err == ErrNotFound {
			writeError(w, http.StatusNotFound, "no account for that code")
			return
		} else if err != nil {
			log.Printf("saving state: %v", err)
			writeError(w, http.StatusInternalServerError, "could not save progress")
			return
		}
		writeJSON(w, http.StatusOK, map[string]int64{"updatedAt": updatedAt})

	default:
		writeError(w, http.StatusMethodNotAllowed, "use GET or PUT")
	}
}

// handleShare mints (POST) or revokes (DELETE ?token=) a read-only share link
// for the account identified by the recovery code. The share token grants read
// access only and never exposes the recovery code.
func (s *server) handleShare(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "account storage is not enabled")
		return
	}
	code := bearerCode(r)
	if code == "" {
		writeError(w, http.StatusUnauthorized, "missing recovery code")
		return
	}

	switch r.Method {
	case http.MethodPost:
		token, err := s.store.CreateShare(code)
		if err == ErrNotFound {
			writeError(w, http.StatusNotFound, "no account for that code")
			return
		}
		if err != nil {
			log.Printf("creating share: %v", err)
			writeError(w, http.StatusInternalServerError, "could not create share link")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"token": token})

	case http.MethodDelete:
		token := strings.TrimSpace(r.URL.Query().Get("token"))
		if token == "" {
			writeError(w, http.StatusBadRequest, "missing token")
			return
		}
		if err := s.store.RevokeShare(code, token); err == ErrNotFound {
			writeError(w, http.StatusNotFound, "no such share for this account")
			return
		} else if err != nil {
			log.Printf("revoking share: %v", err)
			writeError(w, http.StatusInternalServerError, "could not revoke share")
			return
		}
		w.WriteHeader(http.StatusNoContent)

	default:
		writeError(w, http.StatusMethodNotAllowed, "use POST or DELETE")
	}
}

// handleShared serves the read-only state a share token points to. No
// authentication: the token in the URL is the read capability.
func (s *server) handleShared(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "account storage is not enabled")
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "only GET is supported")
		return
	}
	token := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/api/shared/"))
	if token == "" {
		writeError(w, http.StatusBadRequest, "missing share token")
		return
	}
	data, err := s.store.LoadShared(token)
	if err == ErrNotFound {
		writeError(w, http.StatusNotFound, "this shared link is invalid or was turned off")
		return
	}
	if err != nil {
		log.Printf("loading shared: %v", err)
		writeError(w, http.StatusInternalServerError, "could not load shared progress")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Write(data)
}

// dirHasIndex reports whether dir contains an index.html file.
func dirHasIndex(dir string) bool {
	info, err := os.Stat(dir + "/index.html")
	return err == nil && !info.IsDir()
}

// spaHandler serves static assets from dir and falls back to index.html for
// any unknown path, so client-side routing works. Requests under /api are
// never routed here (the mux matches the more specific /api/... patterns
// first), so this only handles the frontend.
func spaHandler(dir string) http.Handler {
	fs := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := filepath.Clean(r.URL.Path)
		info, err := os.Stat(filepath.Join(dir, clean))
		// Serve index.html for unknown paths (client-side routes) and for the
		// root/any directory. index.html must never be cached, or clients keep
		// loading an old build that references since-deleted hashed asset files.
		if os.IsNotExist(err) || (info != nil && info.IsDir()) {
			w.Header().Set("Cache-Control", "no-cache")
			// CSP belongs on the document, not on the JSON API or the assets —
			// it governs what the page is allowed to load and connect to.
			w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		// Vite emits content-hashed asset filenames (e.g. index-HNFTQMSo.js),
		// so their contents never change under a given name — cache forever.
		if strings.HasPrefix(clean, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		fs.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		log.Printf("encoding response: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
