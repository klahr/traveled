package main

// HTTP middleware: compression, CORS, and security headers.

import (
	"compress/gzip"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
)

// ── Compression ─────────────────────────────────────────────────────────

// compressibleTypes are the content types worth gzipping. A whitelist rather
// than a blacklist of already-compressed formats: a new binary asset should
// default to being left alone, not to being pointlessly re-compressed.
//
// The app's own payloads — the JSON API and the JS/CSS bundles — compress about
// 4x, which is the single biggest transfer win. The bundled KaTeX fonts
// (font/woff2) are already deflate-compressed internally, so running them
// through gzip burns CPU to make them very slightly larger.
var compressibleTypes = []string{
	"text/",
	"application/json",
	"application/javascript",
	"application/xml",
	"application/manifest+json",
	"image/svg+xml",
}

func compressibleType(contentType string) bool {
	ct := contentType
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = ct[:i] // strip "; charset=utf-8"
	}
	ct = strings.ToLower(strings.TrimSpace(ct))
	for _, p := range compressibleTypes {
		if strings.HasPrefix(ct, p) {
			return true
		}
	}
	return false
}

// bodylessStatus reports whether a status code forbids a response body. Writing
// a gzip stream under one of these is a protocol violation: 204 in particular is
// what /api/share returns on a successful revoke, and gzip's ~20-byte footer was
// enough to make Go log "request method or response status code does not allow
// body" on every one.
func bodylessStatus(status int) bool {
	return status == http.StatusNoContent ||
		status == http.StatusNotModified ||
		(status >= 100 && status < 200)
}

// gzipResponseWriter compresses the response body, but only once it knows the
// status and content type — so the decision is deferred to WriteHeader (or the
// first Write, which implies 200).
type gzipResponseWriter struct {
	http.ResponseWriter
	gz      *gzip.Writer
	decided bool
	useGzip bool
}

func (w *gzipResponseWriter) decide(status int) {
	if w.decided {
		return
	}
	w.decided = true
	w.useGzip = !bodylessStatus(status) && compressibleType(w.Header().Get("Content-Type"))
	if w.useGzip {
		// Content-Length describes the uncompressed body and no longer matches.
		// Only drop it when we actually compress: deleting it unconditionally
		// forced chunked encoding even on responses passed straight through.
		w.Header().Del("Content-Length")
		w.Header().Set("Content-Encoding", "gzip")
	}
}

func (w *gzipResponseWriter) WriteHeader(status int) {
	w.decide(status)
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipResponseWriter) Write(b []byte) (int, error) {
	if !w.decided {
		w.decide(http.StatusOK)
	}
	if w.useGzip {
		return w.gz.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

// Unwrap lets http.ResponseController reach the underlying writer (Flush etc.).
func (w *gzipResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

var gzipPool = sync.Pool{New: func() any { return gzip.NewWriter(io.Discard) }}

// withGzip compresses responses for clients that advertise gzip support, when
// the status allows a body and the content type benefits from it.
func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Advertise that the response varies by encoding whether or not we end up
		// compressing, so a shared cache can't serve a gzipped body to a client
		// that didn't ask for one.
		w.Header().Add("Vary", "Accept-Encoding")

		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}

		gz := gzipPool.Get().(*gzip.Writer)
		gz.Reset(w)
		gw := &gzipResponseWriter{ResponseWriter: w, gz: gz}
		defer func() {
			if gw.useGzip {
				gz.Close()
			} else {
				// Never wrote through it; reset so the pooled writer holds no
				// reference to this response and emits nothing.
				gz.Reset(io.Discard)
			}
			gzipPool.Put(gz)
		}()
		next.ServeHTTP(gw, r)
	})
}

// ── CORS ────────────────────────────────────────────────────────────────

// allowedOrigins is read from ALLOWED_ORIGIN: a comma-separated list, or "*" for
// any origin. Empty (the default) sends no CORS headers at all.
//
// The app does not need CORS in either supported setup: production serves the
// API and the UI from one origin (see STATIC_DIR), and the Vite dev server
// proxies /api to the backend, so the browser sees same-origin requests either
// way. It is only needed for a split deployment using VITE_API_BASE.
//
// It used to be an unconditional "*", which also covered /api/state and
// /api/share — the endpoints authenticated by the recovery code, with
// Authorization explicitly allow-listed. That did not leak anything on its own
// (an attacker still needs the code, and cannot read another origin's
// localStorage), but it did let any page in the world drive requests at this
// server through a visitor's browser and IP. Off by default is the better
// posture; opt in when a split deployment actually needs it.
func allowedOrigins() []string {
	raw := strings.TrimSpace(os.Getenv("ALLOWED_ORIGIN"))
	if raw == "" {
		return nil
	}
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if p := strings.TrimSpace(part); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// withCORS grants cross-origin access to the configured origins only.
func withCORS(origins []string, next http.Handler) http.Handler {
	anyOrigin := len(origins) == 1 && origins[0] == "*"

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(origins) == 0 {
			// No cross-origin access configured. Preflights are still answered,
			// just without the allow headers, so the browser reports a clear CORS
			// denial rather than hanging.
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
			return
		}

		origin := r.Header.Get("Origin")
		allow := ""
		switch {
		case anyOrigin:
			allow = "*"
		case origin != "":
			for _, o := range origins {
				if o == origin {
					allow = origin
					break
				}
			}
		}

		if allow != "" {
			w.Header().Set("Access-Control-Allow-Origin", allow)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			w.Header().Set("Access-Control-Max-Age", "600")
			if !anyOrigin {
				// The response body depends on which origin asked, so caches must
				// key on it.
				w.Header().Add("Vary", "Origin")
			}
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ── Security headers ────────────────────────────────────────────────────

// contentSecurityPolicy is applied to the HTML document only (see spaHandler).
//
//   - script-src 'self': the Vite build emits no inline scripts, so no
//     'unsafe-inline' or nonce is needed.
//   - style-src needs 'unsafe-inline': React's `style` prop and the globe's
//     tooltip markup both produce inline style attributes.
//   - fonts.googleapis.com / fonts.gstatic.com: index.html loads three families
//     from Google Fonts. Self-hosting them would let both be dropped.
//   - blob: for worker-src and img-src: three.js may generate textures and
//     workers from blobs.
//   - connect-src 'self': the only fetches are to this server's own /api.
var contentSecurityPolicy = strings.Join([]string{
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
	"font-src 'self' data: https://fonts.gstatic.com",
	"img-src 'self' data: blob:",
	"connect-src 'self'",
	"worker-src 'self' blob:",
	"object-src 'none'",
	"base-uri 'self'",
	"frame-ancestors 'none'",
	"form-action 'none'",
}, "; ")

// withSecurityHeaders sets the headers that apply to every response. They are
// cheap and unconditional: nosniff stops a browser second-guessing a declared
// content type, and no-referrer keeps share tokens — which live in the query
// string of a share URL — out of the Referer header on outbound link clicks.
func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}
