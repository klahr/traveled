// Command server exposes the Kultur-Rese-Index (KRI) cultural-distance API.
//
// It loads Hofstede + World Values Survey dimensions for ~195 countries from an
// embedded JSON file and, on request, computes the normalized Euclidean cultural
// distance of every country relative to a chosen "home" country.
package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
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

type server struct {
	countries   map[string]Dimensions
	maxDistance float64 // empirical max pairwise distance, the CD normalizer
	store       *Store  // anonymous account storage; nil disables account endpoints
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
	log.Printf("loaded %d countries from %s", len(countries), dataFile)

	maxDistance := maxPairwiseDistance(countries)
	if maxDistance <= 0 {
		// Fewer than two distinct countries; fall back so we never divide by 0.
		maxDistance = theoreticalMaxDistance
	}
	log.Printf("cultural-distance normalizer (empirical max pairwise distance): %.1f", maxDistance)

	srv := &server{countries: countries, maxDistance: maxDistance}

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
		log.Printf("account storage ready at %s", dataDir)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/countries", srv.handleCountries)
	mux.HandleFunc("/api/health", srv.handleHealth)
	mux.HandleFunc("/api/account", srv.handleAccount)
	mux.HandleFunc("/api/state", srv.handleState)
	mux.HandleFunc("/api/share", srv.handleShare)
	mux.HandleFunc("/api/shared/", srv.handleShared)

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
	if err := http.ListenAndServe(addr, withCORS(mux)); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

// culturalDistance computes the normalized Euclidean distance between two
// countries, scaled into the 0..100 range and rounded to one decimal. It
// normalizes against the empirical maximum distance in the data set, so the
// most dissimilar pair on record reads as ~100.
func (s *server) culturalDistance(a, b Dimensions) float64 {
	va, vb := a.vector(), b.vector()
	var sumSq float64
	for i := 0; i < numDimensions; i++ {
		diff := va[i] - vb[i]
		sumSq += diff * diff
	}
	cd := (math.Sqrt(sumSq) / s.maxDistance) * cdScale
	return math.Round(cd*10) / 10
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

	homeDims, ok := s.countries[home]
	if !ok {
		writeError(w, http.StatusBadRequest,
			fmt.Sprintf("unknown home country code %q", home))
		return
	}

	results := make([]CountryResult, 0, len(s.countries))
	for code, dims := range s.countries {
		results = append(results, CountryResult{
			Code:    code,
			Country: dims.Country,
			CD:      s.culturalDistance(dims, homeDims),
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

	writeJSON(w, http.StatusOK, map[string]any{
		"home":      home,
		"homeName":  homeDims.Country,
		"count":     len(results),
		"countries": results,
	})
}

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"countries": len(s.countries),
		"accounts":  s.store != nil,
	})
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
		if _, err := os.Stat(filepath.Join(dir, clean)); os.IsNotExist(err) {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		fs.ServeHTTP(w, r)
	})
}

// withCORS wraps a handler with permissive CORS headers so any frontend origin
// can query the API during development.
func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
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
