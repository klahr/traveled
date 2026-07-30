package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLimiterAllowsBurstThenThrottles(t *testing.T) {
	l := NewLimiter(10, 5)
	for i := 0; i < 5; i++ {
		if !l.Allow("1.2.3.4") {
			t.Fatalf("request %d within burst of 5 was rejected", i+1)
		}
	}
	if l.Allow("1.2.3.4") {
		t.Error("request 6 exceeded the burst of 5 but was allowed")
	}
}

func TestLimiterIsPerKey(t *testing.T) {
	l := NewLimiter(10, 2)
	for i := 0; i < 2; i++ {
		l.Allow("1.1.1.1")
	}
	if l.Allow("1.1.1.1") {
		t.Error("exhausted key was allowed")
	}
	if !l.Allow("2.2.2.2") {
		t.Error("a different key must have its own allowance")
	}
}

// TestLimiterGCKeepsThrottledKeys makes sure the idle-bucket sweep can't be used
// as a bypass: garbage-collecting a bucket that still owes tokens would hand the
// abuser a fresh full allowance.
func TestLimiterGCKeepsThrottledKeys(t *testing.T) {
	l := NewLimiter(10, 3)
	for i := 0; i < 3; i++ {
		l.Allow("9.9.9.9")
	}
	l.mu.Lock()
	l.gcLocked(l.buckets["9.9.9.9"].last)
	_, stillTracked := l.buckets["9.9.9.9"]
	l.mu.Unlock()

	if !stillTracked {
		t.Fatal("gc dropped a bucket that had no tokens left; the next request would get a fresh burst")
	}
	if l.Allow("9.9.9.9") {
		t.Error("throttled key was allowed after gc")
	}
}

// ── clientIP ────────────────────────────────────────────────────────────
// The rate limiter is only as good as its key. If a client can control the key
// it can mint a fresh bucket per request and the limit is decorative.

func TestClientIPIgnoresForwardedHeaderFromUntrustedPeer(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/account", nil)
	r.RemoteAddr = "203.0.113.7:44321" // public address: not a trusted proxy
	r.Header.Set("X-Forwarded-For", "1.1.1.1")

	if got := clientIP(r); got != "203.0.113.7" {
		t.Errorf("clientIP = %q, want the real peer 203.0.113.7 — a public peer must not be able to set its own key", got)
	}
}

func TestClientIPUsesForwardedHeaderFromLoopback(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/account", nil)
	r.RemoteAddr = "127.0.0.1:8080"
	r.Header.Set("X-Forwarded-For", "198.51.100.23")

	if got := clientIP(r); got != "198.51.100.23" {
		t.Errorf("clientIP = %q, want 198.51.100.23 — behind a trusted proxy every peer is loopback, so the header must be honoured", got)
	}
}

// TestClientIPResistsForwardedSpoofing is the important one. nginx appends the
// peer it actually saw, so the last element is authoritative and anything the
// client pre-seeded sits to its left.
func TestClientIPResistsForwardedSpoofing(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/account", nil)
	r.RemoteAddr = "127.0.0.1:8080"
	// Client sent "X-Forwarded-For: 1.2.3.4"; nginx appended the address it saw.
	r.Header.Set("X-Forwarded-For", "1.2.3.4, 198.51.100.23")

	if got := clientIP(r); got != "198.51.100.23" {
		t.Errorf("clientIP = %q, want 198.51.100.23 — the client-supplied prefix must be ignored", got)
	}
}

func TestClientIPFallsBackWhenForwardedIsGarbage(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/api/account", nil)
	r.RemoteAddr = "127.0.0.1:8080"
	r.Header.Set("X-Forwarded-For", "not-an-ip")

	if got := clientIP(r); got != "127.0.0.1" {
		t.Errorf("clientIP = %q, want the peer 127.0.0.1", got)
	}
}

// ── middleware ──────────────────────────────────────────────────────────

func TestLimitedReturns429WithRetryAfter(t *testing.T) {
	l := NewLimiter(10, 1)
	h := limited(l, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})

	req := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/account", nil)
		r.RemoteAddr = "203.0.113.9:1234"
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}

	if w := req(); w.Code != http.StatusOK {
		t.Fatalf("first request = %d, want 200", w.Code)
	}
	w := req()
	if w.Code != http.StatusTooManyRequests {
		t.Errorf("second request = %d, want 429", w.Code)
	}
	if w.Header().Get("Retry-After") == "" {
		t.Error("429 must carry a Retry-After header")
	}
}

// TestLimitedExemptsPreflight — a throttled CORS preflight surfaces in the
// browser as an opaque CORS error rather than the 429 we meant to send.
func TestLimitedExemptsPreflight(t *testing.T) {
	l := NewLimiter(10, 1)
	reached := 0
	h := limited(l, func(w http.ResponseWriter, r *http.Request) { reached++ })

	for i := 0; i < 5; i++ {
		r := httptest.NewRequest(http.MethodOptions, "/api/account", nil)
		r.RemoteAddr = "203.0.113.11:1234"
		h(httptest.NewRecorder(), r)
	}
	if reached != 5 {
		t.Errorf("preflight requests reached handler %d times, want 5", reached)
	}
}
