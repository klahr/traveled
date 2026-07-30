package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestServer(t *testing.T) *server {
	t.Helper()
	countries := loadDataset(t)
	return &server{
		countries:   countries,
		maxDistance: maxPairwiseDistance(countries),
		centroid:    culturalCentroid(countries),
	}
}

func getCountries(t *testing.T, s *server, query string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/countries"+query, nil)
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	s.handleCountries(w, r)
	return w
}

func TestCountriesDefaultsToSweden(t *testing.T) {
	s := newTestServer(t)
	w := getCountries(t, s, "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}
	var body struct {
		Home      string `json:"home"`
		HomeName  string `json:"homeName"`
		Count     int    `json:"count"`
		Countries []struct {
			Code string  `json:"code"`
			CD   float64 `json:"cd"`
		} `json:"countries"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if body.Home != defaultHome || body.HomeName != "Sweden" {
		t.Errorf("home = %q/%q, want SE/Sweden", body.Home, body.HomeName)
	}
	if body.Count != len(s.countries) {
		t.Errorf("count = %d, want %d", body.Count, len(s.countries))
	}
	for _, c := range body.Countries {
		if c.Code == defaultHome && c.CD != 0 {
			t.Errorf("home country CD = %v, want 0", c.CD)
		}
	}
}

func TestCountriesAcceptsLowercaseAndWhitespaceHome(t *testing.T) {
	s := newTestServer(t)
	a := getCountries(t, s, "?home=jp", nil).Body.Bytes()
	b := getCountries(t, s, "?home=%20JP%20", nil).Body.Bytes()
	if !bytes.Equal(a, b) {
		t.Error("home code normalization is inconsistent between lowercase and padded input")
	}
}

func TestCountriesRejectsUnknownHome(t *testing.T) {
	s := newTestServer(t)
	w := getCountries(t, s, "?home=ZZ", nil)
	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
}

func TestCountriesSupportsCentroidHome(t *testing.T) {
	s := newTestServer(t)
	w := getCountries(t, s, "?home="+centroidHome, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}
	var body struct {
		Home      string `json:"home"`
		Countries []struct {
			Code string `json:"code"`
		} `json:"countries"`
	}
	json.Unmarshal(w.Body.Bytes(), &body)
	if body.Home != centroidHome {
		t.Errorf("home = %q, want %q", body.Home, centroidHome)
	}
	// The synthetic centroid must never appear as a selectable destination.
	for _, c := range body.Countries {
		if c.Code == centroidHome {
			t.Error("CENTROID leaked into the country list")
		}
	}
}

func TestCountriesRejectsNonGET(t *testing.T) {
	s := newTestServer(t)
	r := httptest.NewRequest(http.MethodPost, "/api/countries", nil)
	w := httptest.NewRecorder()
	s.handleCountries(w, r)
	if w.Code != http.StatusMethodNotAllowed {
		t.Errorf("status = %d, want 405", w.Code)
	}
}

// ── Caching ─────────────────────────────────────────────────────────────

func TestCountriesIsByteStableAcrossRequests(t *testing.T) {
	s := newTestServer(t)
	first := getCountries(t, s, "?home=US", nil)
	second := getCountries(t, s, "?home=US", nil)
	if !bytes.Equal(first.Body.Bytes(), second.Body.Bytes()) {
		t.Error("repeated requests for the same home returned different bytes")
	}
	if first.Header().Get("ETag") != second.Header().Get("ETag") {
		t.Error("ETag is not stable for the same home")
	}
}

func TestCountriesETagDiffersByHome(t *testing.T) {
	s := newTestServer(t)
	se := getCountries(t, s, "?home=SE", nil).Header().Get("ETag")
	us := getCountries(t, s, "?home=US", nil).Header().Get("ETag")
	if se == "" || us == "" {
		t.Fatal("ETag must be set")
	}
	if se == us {
		t.Error("different homes produced the same ETag; a cached client would see the wrong distances")
	}
}

func TestCountriesReturns304ForMatchingETag(t *testing.T) {
	s := newTestServer(t)
	etag := getCountries(t, s, "?home=SE", nil).Header().Get("ETag")

	w := getCountries(t, s, "?home=SE", map[string]string{"If-None-Match": etag})
	if w.Code != http.StatusNotModified {
		t.Errorf("status = %d, want 304", w.Code)
	}
	if w.Body.Len() != 0 {
		t.Errorf("304 carried %d body bytes, want 0", w.Body.Len())
	}
	// Still 200 with a body when the ETag doesn't match.
	w = getCountries(t, s, "?home=SE", map[string]string{"If-None-Match": `"stale"`})
	if w.Code != http.StatusOK || w.Body.Len() == 0 {
		t.Errorf("stale ETag: status = %d, body = %d bytes; want 200 with a body", w.Code, w.Body.Len())
	}
}

// TestCountriesETagIsNotReusedAcrossHomes is the failure mode a naive cache
// invites: serving 304 to a client that has SE cached but is now asking for US.
func TestCountriesETagIsNotReusedAcrossHomes(t *testing.T) {
	s := newTestServer(t)
	seEtag := getCountries(t, s, "?home=SE", nil).Header().Get("ETag")
	w := getCountries(t, s, "?home=US", map[string]string{"If-None-Match": seEtag})
	if w.Code == http.StatusNotModified {
		t.Fatal("served 304 for a different home; the client would show Swedish distances for a US home")
	}
}

func TestEtagMatches(t *testing.T) {
	const etag = `"abc123"`
	for _, header := range []string{etag, "*", `"other", "abc123"`, `W/"abc123"`, ` "abc123" `} {
		if !etagMatches(header, etag) {
			t.Errorf("etagMatches(%q) = false, want true", header)
		}
	}
	for _, header := range []string{"", `"nope"`, `"abc12"`, `"abc1234"`} {
		if etagMatches(header, etag) {
			t.Errorf("etagMatches(%q) = true, want false", header)
		}
	}
}

// TestCountriesCacheDoesNotChangeResults pins the refactor: the cached path must
// produce exactly the distances a direct computation would.
func TestCountriesCacheDoesNotChangeResults(t *testing.T) {
	s := newTestServer(t)
	for _, home := range []string{"SE", "US", "JP", centroidHome} {
		w := getCountries(t, s, "?home="+home, nil)
		var body struct {
			Countries []struct {
				Code string  `json:"code"`
				CD   float64 `json:"cd"`
			} `json:"countries"`
		}
		json.Unmarshal(w.Body.Bytes(), &body)

		var homeVec [numDimensions]float64
		if home == centroidHome {
			homeVec = s.centroid
		} else {
			homeVec = s.countries[home].vector()
		}
		for _, c := range body.Countries {
			want := s.normalizedCD(euclid(s.countries[c.Code].vector(), homeVec))
			if c.CD != want {
				t.Fatalf("home %s, %s: CD = %v, want %v", home, c.Code, c.CD, want)
			}
		}
	}
}
