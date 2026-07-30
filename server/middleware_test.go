package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// serve runs a handler through the middleware stack under test.
func serve(t *testing.T, h http.Handler, method, target string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, target, nil)
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// ── Compression ─────────────────────────────────────────────────────────

func TestGzipCompressesJSON(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Write([]byte(strings.Repeat(`{"a":1},`, 200)))
	}))
	w := serve(t, h, http.MethodGet, "/api/countries", map[string]string{"Accept-Encoding": "gzip"})

	if got := w.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	zr, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatalf("body is not valid gzip: %v", err)
	}
	body, _ := io.ReadAll(zr)
	if len(body) != 1600 {
		t.Errorf("decompressed %d bytes, want 1600", len(body))
	}
}

// TestGzipSkipsBodylessStatuses is the 204 bug: /api/share returns 204 on a
// successful revoke, and gzip's footer was being written as its body, which the
// HTTP spec forbids and Go logs a warning about.
func TestGzipSkipsBodylessStatuses(t *testing.T) {
	for _, status := range []int{http.StatusNoContent, http.StatusNotModified} {
		h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
		}))
		w := serve(t, h, http.MethodDelete, "/api/share?token=x", map[string]string{"Accept-Encoding": "gzip"})

		if got := w.Header().Get("Content-Encoding"); got != "" {
			t.Errorf("status %d: Content-Encoding = %q, want empty", status, got)
		}
		if w.Body.Len() != 0 {
			t.Errorf("status %d: wrote %d body bytes, want 0", status, w.Body.Len())
		}
	}
}

// TestGzipSkipsAlreadyCompressedTypes — the bundled KaTeX fonts are woff2, which
// is deflate-compressed internally; re-compressing costs CPU to gain nothing.
func TestGzipSkipsAlreadyCompressedTypes(t *testing.T) {
	for _, ct := range []string{"font/woff2", "image/png", "application/octet-stream", "video/mp4"} {
		h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", ct)
			w.Write([]byte(strings.Repeat("x", 4096)))
		}))
		w := serve(t, h, http.MethodGet, "/assets/f.woff2", map[string]string{"Accept-Encoding": "gzip"})

		if got := w.Header().Get("Content-Encoding"); got != "" {
			t.Errorf("%s: Content-Encoding = %q, want empty", ct, got)
		}
		if w.Body.Len() != 4096 {
			t.Errorf("%s: body was altered (%d bytes)", ct, w.Body.Len())
		}
	}
}

func TestGzipCompressesTextTypes(t *testing.T) {
	for _, ct := range []string{"text/html; charset=utf-8", "text/css", "application/javascript", "image/svg+xml"} {
		h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", ct)
			w.Write([]byte(strings.Repeat("x", 4096)))
		}))
		w := serve(t, h, http.MethodGet, "/", map[string]string{"Accept-Encoding": "gzip"})
		if got := w.Header().Get("Content-Encoding"); got != "gzip" {
			t.Errorf("%s: Content-Encoding = %q, want gzip", ct, got)
		}
	}
}

// TestGzipPreservesContentLengthWhenPassingThrough — Content-Length was being
// deleted unconditionally, forcing chunked encoding even on uncompressed bodies.
func TestGzipPreservesContentLengthWhenPassingThrough(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "font/woff2")
		w.Header().Set("Content-Length", "5")
		w.Write([]byte("hello"))
	}))
	w := serve(t, h, http.MethodGet, "/assets/f.woff2", map[string]string{"Accept-Encoding": "gzip"})
	if got := w.Header().Get("Content-Length"); got != "5" {
		t.Errorf("Content-Length = %q, want 5 to survive a pass-through", got)
	}
}

func TestGzipDropsContentLengthWhenCompressing(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", "5")
		w.Write([]byte("hello"))
	}))
	w := serve(t, h, http.MethodGet, "/api/health", map[string]string{"Accept-Encoding": "gzip"})
	if got := w.Header().Get("Content-Length"); got != "" {
		t.Errorf("Content-Length = %q, want it dropped when the body is compressed", got)
	}
}

func TestGzipHonoursMissingAcceptEncoding(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte("plain"))
	}))
	w := serve(t, h, http.MethodGet, "/api/health", nil)
	if got := w.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("Content-Encoding = %q for a client that didn't ask", got)
	}
	if w.Body.String() != "plain" {
		t.Errorf("body = %q, want plain", w.Body.String())
	}
}

// TestGzipAlwaysSetsVary — without Vary a shared cache could hand a gzipped body
// to a client that never advertised gzip.
func TestGzipAlwaysSetsVary(t *testing.T) {
	h := withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte("x"))
	}))
	for _, ae := range []string{"gzip", ""} {
		w := serve(t, h, http.MethodGet, "/api/health", map[string]string{"Accept-Encoding": ae})
		if !strings.Contains(w.Header().Get("Vary"), "Accept-Encoding") {
			t.Errorf("Accept-Encoding %q: Vary = %q, want it to include Accept-Encoding", ae, w.Header().Get("Vary"))
		}
	}
}

// ── CORS ────────────────────────────────────────────────────────────────

func okHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
}

// TestCORSDisabledByDefault — the old unconditional "*" also covered the
// recovery-code-authenticated endpoints.
func TestCORSDisabledByDefault(t *testing.T) {
	h := withCORS(nil, okHandler())
	w := serve(t, h, http.MethodGet, "/api/state", map[string]string{"Origin": "https://evil.example"})
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("Access-Control-Allow-Origin = %q, want none when unconfigured", got)
	}
}

func TestCORSAllowsConfiguredOriginOnly(t *testing.T) {
	h := withCORS([]string{"https://app.example"}, okHandler())

	w := serve(t, h, http.MethodGet, "/api/countries", map[string]string{"Origin": "https://app.example"})
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "https://app.example" {
		t.Errorf("allowed origin got %q", got)
	}
	if !strings.Contains(w.Header().Get("Vary"), "Origin") {
		t.Error("a per-origin response must Vary on Origin")
	}

	w = serve(t, h, http.MethodGet, "/api/countries", map[string]string{"Origin": "https://evil.example"})
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("unlisted origin got %q, want none", got)
	}
}

func TestCORSWildcardStillSupported(t *testing.T) {
	h := withCORS([]string{"*"}, okHandler())
	w := serve(t, h, http.MethodGet, "/api/countries", map[string]string{"Origin": "https://anywhere.example"})
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("Access-Control-Allow-Origin = %q, want *", got)
	}
}

func TestCORSPreflightAnsweredEitherWay(t *testing.T) {
	for name, origins := range map[string][]string{"disabled": nil, "enabled": {"https://app.example"}} {
		h := withCORS(origins, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("%s: preflight reached the handler", name)
		}))
		w := serve(t, h, http.MethodOptions, "/api/state", map[string]string{"Origin": "https://app.example"})
		if w.Code != http.StatusNoContent {
			t.Errorf("%s: preflight = %d, want 204", name, w.Code)
		}
	}
}

// ── Security headers ────────────────────────────────────────────────────

func TestSecurityHeadersAreSet(t *testing.T) {
	h := withSecurityHeaders(okHandler())
	w := serve(t, h, http.MethodGet, "/", nil)
	for header, want := range map[string]string{
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy":        "no-referrer",
		"X-Frame-Options":        "DENY",
	} {
		if got := w.Header().Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
}

// TestCSPCoversTheDirectivesTheAppNeeds guards against tightening the policy in a
// way that would break the page — verified in a real browser, but cheap to pin.
func TestCSPCoversTheDirectivesTheAppNeeds(t *testing.T) {
	needed := []string{
		"default-src 'self'",
		"frame-ancestors 'none'",
		"object-src 'none'",
		// React's style prop and the globe's tooltip markup emit inline styles.
		"'unsafe-inline'",
		// index.html loads three families from Google Fonts.
		"https://fonts.googleapis.com",
		"https://fonts.gstatic.com",
		// three.js can build textures and workers from blobs.
		"blob:",
	}
	for _, want := range needed {
		if !strings.Contains(contentSecurityPolicy, want) {
			t.Errorf("CSP is missing %q; the app will break", want)
		}
	}
	// Inline *scripts* must stay forbidden — the build emits none.
	if strings.Contains(contentSecurityPolicy, "script-src 'self' 'unsafe-inline'") {
		t.Error("CSP allows inline scripts; the Vite build does not need it")
	}
}

func TestCompressibleTypeIgnoresCharsetParameter(t *testing.T) {
	if !compressibleType("application/json; charset=utf-8") {
		t.Error("charset parameter should not defeat the content-type match")
	}
	if !compressibleType("TEXT/HTML") {
		t.Error("content-type matching should be case-insensitive")
	}
	if compressibleType("") {
		t.Error("an unset content type should not be compressed")
	}
}
