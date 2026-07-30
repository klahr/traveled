package main

// Per-client rate limiting for the endpoints that consume server resources.
//
// The account endpoints are unauthenticated by design — POST /api/account mints
// a fresh recovery code for anyone who asks, because that is what "anonymous
// account, no email, no password" means. Without a limit that also makes it an
// open file-creation primitive: a loop creates one file per request until the
// filesystem runs out of inodes. The same applies to POST /api/share.
//
// This is a token bucket per client, held in memory. Deliberately not backed by
// anything: the server is a single self-contained binary with no database (see
// store.go), and a restart clearing the buckets is an acceptable trade for
// keeping that property. It stops sustained abuse, which is the actual threat —
// filling a disk takes far longer than an uptime.

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// bucket is one client's token allowance. Tokens refill continuously at
// Limiter.rate; `last` is when the balance was last brought up to date.
type bucket struct {
	tokens float64
	last   time.Time
}

// Limiter is a keyed token-bucket rate limiter. Zero tolerance for unbounded
// growth: idle buckets are swept periodically, so a flood of distinct source
// addresses can't turn the limiter itself into the memory leak.
type Limiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket
	rate    float64 // tokens per second
	burst   float64 // bucket capacity
	nextGC  time.Time
}

// gcInterval is how often Allow sweeps fully-refilled (idle) buckets.
const gcInterval = 10 * time.Minute

// NewLimiter builds a limiter allowing `perHour` requests per key in the steady
// state, with `burst` available immediately. Burst is what makes the limits
// usable: a real user creating an account and a share link back-to-back must
// not be throttled, while a script hammering the endpoint settles to perHour.
func NewLimiter(perHour, burst int) *Limiter {
	if burst < 1 {
		burst = 1
	}
	return &Limiter{
		buckets: make(map[string]*bucket),
		rate:    float64(perHour) / 3600.0,
		burst:   float64(burst),
	}
}

// Allow reports whether the key may proceed, consuming a token if so.
func (l *Limiter) Allow(key string) bool {
	now := time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	if now.After(l.nextGC) {
		l.gcLocked(now)
		l.nextGC = now.Add(gcInterval)
	}

	b := l.buckets[key]
	if b == nil {
		// A new key starts with a full bucket, then pays for what it uses.
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	} else {
		b.tokens += now.Sub(b.last).Seconds() * l.rate
		if b.tokens > l.burst {
			b.tokens = l.burst
		}
		b.last = now
	}

	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// gcLocked drops buckets that have refilled to capacity: a full bucket is
// indistinguishable from a key that has never been seen, so keeping it costs
// memory and buys nothing. Callers must hold l.mu.
func (l *Limiter) gcLocked(now time.Time) {
	for key, b := range l.buckets {
		if b.tokens+now.Sub(b.last).Seconds()*l.rate >= l.burst {
			delete(l.buckets, key)
		}
	}
}

// retryAfter is the advertised backoff when a client is throttled: how long
// until one whole token is available again.
func (l *Limiter) retryAfter() string {
	if l.rate <= 0 {
		return "3600"
	}
	secs := int(1/l.rate) + 1
	if secs < 1 {
		secs = 1
	}
	return itoa(secs)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// limited wraps a handler so each client gets at most the limiter's allowance.
// Non-mutating methods are exempt: the limits here exist to protect against
// resource *creation*, and OPTIONS is the CORS preflight, which must always
// succeed or the browser reports a CORS failure instead of the 429.
func limited(l *Limiter, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			next(w, r)
			return
		}
		if !l.Allow(clientIP(r)) {
			w.Header().Set("Retry-After", l.retryAfter())
			writeError(w, http.StatusTooManyRequests,
				"too many requests from your address; please try again later")
			return
		}
		next(w, r)
	}
}

// trustedProxy reports whether the immediate peer is one we let set
// X-Forwarded-For. Only loopback and private ranges qualify, which covers the
// intended deployment (nginx on the same host, see deploy/traveled.service) and
// nothing reachable from the internet.
func trustedProxy(ip net.IP) bool {
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast())
}

// clientIP is the rate-limiting key: the caller's address as best we can
// establish it.
//
// Behind a reverse proxy every request arrives from 127.0.0.1, so keying on
// RemoteAddr alone would put the whole internet in one bucket. X-Forwarded-For
// fixes that but is client-supplied and trivially spoofed, which would let an
// attacker mint a fresh bucket per request and bypass the limit entirely.
//
// So: only consult the header when the direct peer is itself trusted, and take
// the LAST entry rather than the first. nginx's $proxy_add_x_forwarded_for
// appends the peer it saw, so with one trusted proxy in front the final element
// is the address nginx actually observed — a value the client cannot forge by
// pre-seeding the header. Anything the client sent arrives to the left of it and
// is ignored.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)

	if trustedProxy(peer) {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			candidate := strings.TrimSpace(parts[len(parts)-1])
			if ip := net.ParseIP(candidate); ip != nil {
				return ip.String()
			}
		}
	}
	if peer != nil {
		return peer.String()
	}
	return host
}
