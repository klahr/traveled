# Traveled — Kultur·Rese·Index (KRI)

*How far from home have you traveled? Not in kilometers — in culture.*

Traveled is a small self-hosted web app that measures how far you've ventured
across the world's **cultural** map. You log the countries you've visited and
how long you stayed; it scores each destination by its *cultural distance* from
your home country and rolls everything up into a single number — your **Kultur-
Rese-Index (KRI)** — plus a gamified rank and an interactive globe.

Cultural distance is derived from eight cultural dimensions (Hofstede + the
World Values Survey) for ~196 countries, not from geography. Two countries can
be neighbours on the map and worlds apart culturally — or the reverse.

---

## How the score works

Each country you've visited contributes a score:

```
Country score = CD × log₁₀(total days + ½) × region factor
KRI           = Σᵢ  s₍ᵢ₎ / √i     (country scores ranked high→low)
```

- **CD — cultural distance (0–100).** The normalized Euclidean distance between
  your home country and the destination across the eight dimensions:

  ```
  CD = √( Σᵢ (hᵢ − cᵢ)² ) / d_max × 100
  ```

  where `hᵢ`/`cᵢ` are the home's and destination's scores on dimension `i`, and
  `d_max` is the largest distance between any two countries in the data set — so
  the most culturally different real pair sits at exactly 100.

- **log₁₀(total days + ½).** Diminishing returns: your first days abroad teach
  you the most. All days in a country are *pooled before* the logarithm, so
  splitting one long stay into many short ones can't inflate the score. The ½
  offset (rather than +1) pulls the very short end down, so a single-day stamp
  is worth about a fifth of a week rather than a third.

- **Region factor (1.0–1.3).** A graded, casual self-report of how widely a trip
  roamed — one spot (×1.0), one region (×1.1), a few regions (×1.2), or all over
  (×1.3). It's day-weighted per country (the average of its trips' factors
  weighted by days), so a single wide-roaming day can't multiply an entire
  country's score.

- **Breadth damping (`1/√i`).** Per-country scores are ranked highest-first and
  the *i*-th is weighted by `1/√i` — the top country counts in full, the second
  ~0.71×, the third ~0.58×, and so on. Breadth gets diminishing returns while
  depth is untouched (a single country is always rank 1), so a stamp-collector
  can't outscore a committed traveler. It stays monotonic: one more country can
  only raise your KRI.

In the app these formulas are rendered as real math (KaTeX), and the footer
explains each term in plain language.

## Features

- Per-country scoring, gamified rank tiers, and a progress arc.
- **Interactive 3D globe** (globe.gl) that colorizes visited countries on a
  teal → brass → coral cultural-distance gradient, with a distinct home marker.
- Trip-impact chart (countries ranked by share of your KRI) and a travel log
  with per-trip standalone scores. Both collapse by default — the chart to its
  top 10 destinations, the log to a single "show the log" toggle — so a large
  history doesn't turn the dashboard into an endless page.
- Light/dark theme; trips persist locally in your browser (`localStorage`).
- **Anonymous accounts** — save and sync progress across devices with a
  recovery code. No email, no password; the server stores no personal data.
- No map tiles, globe textures, or analytics — the world geometry is bundled and
  the globe is drawn from it, so nothing about your trips leaves the browser
  except what you explicitly save or share. The one remaining runtime request to
  a third party is the web-font stylesheet in `index.html`
  (`fonts.googleapis.com`); self-hosting those three families would remove it and
  let the two font hosts come out of the Content-Security-Policy.

## Architecture

```
server/   Go HTTP API. Loads cultural_dimensions.json (embedded via go:embed),
          computes cultural distance relative to a chosen home country, and can
          also serve the built frontend from one origin.
client/   React + TypeScript + Vite + Tailwind frontend. All KRI scoring,
          ranking, and the globe run in the browser; the server only supplies
          per-country cultural distances.
```

## Requirements

- Go 1.26+
- Node.js 20+ (developed on 25) and npm

## Getting started (development)

Run the API and the Vite dev server in two terminals:

```sh
# 1. Backend — serves the API on :8080
cd server
go run .

# 2. Frontend — hot-reloading dev server on :5173, proxies /api to :8080
cd client
npm install
npm run dev
```

Open http://localhost:5173. Point the dev proxy at a different backend with
`VITE_PROXY_TARGET`.

## Production build (single origin)

Build the frontend and let the Go server serve both the API and the static app:

```sh
cd client && npm run build      # emits client/dist
cd ../server && go run .         # auto-serves ../client/dist if present
```

Then open http://localhost:8080. For a standalone binary, `go build -o traveled .`
in `server/` — the country data is embedded, so the binary is self-contained
(you still need `client/dist` alongside it, or set `STATIC_DIR`).

## HTTP API

| Method | Path                       | Description                                             |
| ------ | -------------------------- | ------------------------------------------------------- |
| `GET`  | `/api/countries?home=SE`   | All countries with cultural distance relative to `home` (ISO 3166-1 alpha-2, default `SE`). |
| `GET`  | `/api/health`              | Liveness check, country count, whether accounts are enabled. |
| `POST` | `/api/account`             | Mint a new anonymous account; returns a `{ code }` recovery code. Rate limited. |
| `GET`  | `/api/state`               | Load saved `{ home, trips }`. Requires `Authorization: Bearer <code>`. |
| `PUT`  | `/api/state`               | Save `{ home, trips }`. Requires `Authorization: Bearer <code>`. |
| `POST` | `/api/share`               | Mint a read-only share token. Requires the recovery code. Rate limited. |
| `DELETE` | `/api/share?token=…`     | Revoke a share token. Requires the recovery code. |
| `GET`  | `/api/shared/<token>`      | Read a shared log. No auth — the token *is* the read capability. |

### Abuse limits

Account and share creation are unauthenticated by design, which without limits
makes them an open file-creation primitive. Three guards, none of which a real
user will meet:

- **Per-IP token bucket** (`server/ratelimit.go`) — 10/hour with a burst of 5 on
  the minting endpoints, 1200/hour with a burst of 60 on state reads and writes.
  Over the limit returns `429` with `Retry-After`. Behind a reverse proxy the key
  comes from the *last* `X-Forwarded-For` entry, and only when the immediate peer
  is loopback or private — otherwise a client could pick its own bucket and the
  limit would be decorative.
- **Hard ceiling** of `maxAccounts` (100 000) live accounts; beyond it minting
  returns `503`.
- **Daily prune** of accounts that were minted but never written to and are older
  than 30 days, plus share tokens whose account is gone. Accounts holding real
  trips are *never* pruned at any age — a recovery code is the only way back in,
  so deleting one is unrecoverable.

### Response headers

`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` (share tokens
live in a URL query string, so they must not leak via `Referer`),
`X-Frame-Options: DENY`, and `Cross-Origin-Opener-Policy: same-origin` on every
response. The HTML document also carries a Content-Security-Policy; the API and
the hashed assets don't, since it governs what a *document* may load.

`/api/countries` is immutable for the life of the binary, so its payload is
marshalled once per home code and served with a strong `ETag` — a returning
client revalidates for free instead of re-downloading ~23 KB. Responses are
gzipped when the status allows a body and the content type benefits; the bundled
`woff2` fonts are left alone, being compressed already.

## Saving progress (anonymous accounts)

By default your trips live only in the current browser (`localStorage`). To sync
across devices, create an account: the server mints a random **recovery code**
(a ~160-bit bearer token) and stores your `{home, trips}` under the SHA-256 hash
of that code. Enter the same code on another device to restore.

There is **no personal data** involved — no email, password, or name — and the
code itself is never stored, only its hash.

Sync works by a server-stamped `updatedAt` timestamp on each save. On startup a
device pulls from the server and **adopts the server copy only if it's newer**
than what that device last synced; otherwise it keeps local (which may hold
unsaved edits) and pushes it up. Changes then auto-save (debounced). So opening
a second device shows the latest, and a stale device no longer clobbers newer
changes just by being opened. The trade-offs, by design:

- The recovery code *is* the credential. Anyone who has it can read/overwrite
  that progress, and there is no way to recover a lost code.
- Genuinely concurrent edits (two devices editing between syncs) resolve
  last-writer-wins by timestamp — there is no field-level merge.
- State is stored as a directory of hash-named files under `DATA_DIR`, guarded
  by a mutex with atomic writes — no external database, so the server stays a
  single self-contained binary. Put the app behind HTTPS in production.

## Configuration

| Variable            | Component | Default            | Purpose                                             |
| ------------------- | --------- | ------------------ | --------------------------------------------------- |
| `PORT`              | server    | `8080`             | Listen port.                                        |
| `STATIC_DIR`        | server    | `../client/dist`   | Directory of the built frontend to serve (API-only if absent/empty). |
| `DATA_DIR`          | server    | `./data`           | Where anonymous-account state is stored. Accounts are disabled if it can't be created. |
| `ALLOWED_ORIGIN`    | server    | *(unset)*          | Comma-separated origins granted cross-origin API access, or `*` for any. Unset sends no CORS headers — the default, and correct for both supported setups (single-origin production, and the Vite dev proxy). Only needed for a split deployment using `VITE_API_BASE`. |
| `VITE_PROXY_TARGET` | client    | `http://localhost:8080` | Dev-server proxy target for `/api`.            |
| `VITE_API_BASE`     | client    | `""`               | API base URL baked in at build time (for split deployments). |

## Data

`server/cultural_dimensions.json` holds eight 0–100 dimension scores per country
(power distance, individualism, masculinity, uncertainty avoidance, long-term
orientation, indulgence, secular-rational values, and self-expression),
compiled from Hofstede's cultural dimensions and the World Values Survey.
Country names are the standard English (CLDR) names. It is embedded into the
binary with `go:embed`, so it is the single canonical copy — don't add a second
one elsewhere in the tree.

> Note: the dimension values are approximations assembled for this project and
> should be treated as illustrative, not authoritative research data.

That caveat is about *precision*, not internal consistency. Two properties are
enforced regardless of how the numbers were sourced (`server/dataset.go`):

- **Well-formedness** — ISO-shaped codes, names present, every value in 0–100.
  Violations are fatal at startup.
- **Distinguishability** — no two countries may share an identical eight-value
  vector. Identical vectors put two different countries at cultural distance
  0.0 from each other, so picking one as home reports the other as "basically
  home". That is not a precision caveat, it's a wrong answer.

The data set ships with a known backlog of duplicate groups, listed in
`knownDuplicateGroups`. It is a ratchet: `go test` fails if a group appears that
isn't on the list, *and* fails if a listed group is fixed but left on it, so the
backlog can only shrink. Resolving a group needs real per-country values —
inventing numbers to break a tie would reproduce the exact problem the check
exists to catch.

## Tests

```sh
cd server && go test ./...     # data integrity, distance math, store, rate limits
cd client && npm test          # scoring invariants (property-based), globe coverage
```

The scoring rules are the product, so the invariants they promise are asserted
rather than left to comments: day pooling is invariant to how a country's visits
are split, the total never falls when a trip is added (the reason
`countryScore` takes a monotone envelope), a single country stays undamped, and
no input from a hand-edited store or a shared blob can drive the index negative
or non-finite. `deploy.sh` runs both suites before it builds.

## License

Copyright (C) 2026 Joachim Klahr.

This program is free software: you can redistribute it and/or modify it under
the terms of the **GNU Affero General Public License** as published by the Free
Software Foundation, either version 3 of the License, or (at your option) any
later version. It is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
FITNESS FOR A PARTICULAR PURPOSE. See the [LICENSE](./LICENSE) file for the full
text.

Because this is an AGPL-covered network application, if you run a modified
version and let others interact with it over a network, you must also offer them
the corresponding source of your modified version.
