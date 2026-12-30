# Runway — Design from First Principles

Working name: **Runway**. A lean, single-binary, forward-looking web server written in Blood, using **Runnable** (a sandboxed ES-subset scripting VM) as both its configuration language and its per-site programmability layer. Defaults to HTTP/3 (QUIC), HTTP/2 (ALPN), HTTP/1.1 keep-alive, and automatic ACME HTTP-01 HTTPS.

---

## 1. First-Principles Rationale

Traditional web servers split configuration and programmability into two worlds:
- **nginx** uses a bespoke declarative DSL; adding logic requires C modules or unsandboxed OpenResty Lua where one bad script can destabilize every site.
- **Caddy** uses a clean declarative config (Caddyfile/JSON), but adding custom logic means writing Go modules and recompiling the server binary with `xcaddy`.

Runway starts from three first principles:
1. **One file, one site, one sandbox.** Dropping `sites/example.com.js` into `sites/` brings the site live; deleting it takes it down. Each site compiles and runs in its own isolated Runnable VM with strict step, memory, call-depth, and wall-time limits.
2. **One language, two speeds.** Static sites pay zero scripting overhead per request. Declarative statements (`root`, `alias`, `cache`, `redirect`, `header`, `tls`) compile into native Blood structs at load time. If a site declares no script routes or `allow` hook, its VM is dropped immediately after loading. Script code runs only for matched routes and hooks.
3. **Zero boilerplate, web-platform shapes.** Config files read like clean statement lists with comments—no `import` line, no `site()` wrapper, no method chaining. The server prepends the `server` module import before compiling. Dynamic handlers take plain `req` objects and return plain response objects via `json()`, `html()`, `text()`, or `{ status, headers, body }`.

---

## 2. Transport & Protocol Stack

Runway serves all protocols through one unified `dispatch_request` pipeline:

- **Plain HTTP (TCP `--port`, default `8080`):** Non-blocking epoll reactor (`http.Reactor`) with HTTP/1.1 keep-alive. Also answers ACME HTTP-01 challenges on `/.well-known/acme-challenge/<token>`.
- **Concurrent HTTPS (TCP `--https-port`, default `8443`):** Epoll-driven (`std.sys.Poll`) non-blocking accept loop feeding a bounded channel and 64 concurrent TLS worker tasks using kernel readiness waits (zero sleep ticks) and per-site SNI certificate selection.
  - **HTTP/2 over TLS (ALPN `h2`):** Multiplexed streams via Blood's `http.H2Conn` feeding the shared dispatch path.
  - **HTTP/1.1 keep-alive fallback (ALPN `http/1.1`):** Persistent connections (up to 1,000 requests/connection, 30 s idle timeout, pipelined-byte preservation, no forced `Connection: close`).
- **HTTP/3 over QUIC (UDP `--https-port`, enabled by default):** Runs `http.h3.Server` (`pkg/quic`) on the same port as TCP HTTPS. TCP HTTPS responses automatically advertise `Alt-Svc: h3=":<port>"; ma=2592000`. Pass `--no-http3` to disable UDP HTTP/3 and `Alt-Svc`.
  - **Multi-cert SNI & live hot-swap:** Vendored `vendor/quic` (see `vendor/quic/UPSTREAM.md`) extends `quic_shim.c` with a `pthread_rwlock_t`-guarded SNI table (`SSL_CTX_set_tlsext_servername_callback` + `SSL_set_SSL_CTX`) supporting exact hostnames, single-label wildcards (`*.example.com`), default fallback (`*`), and live `set_cert` / `remove_cert` hot-swapping. Both `sites/` hot-reloads and ACME HTTP-01 issuance/renewal update HTTP/3 certificates live with zero restarts.
  - **Self-contained native linking:** On Linux, `vendor/quic/package.blood` statically links `libngtcp2`, `libngtcp2_crypto_ossl`, `libssl`, `libcrypto`, `libz`, and `libzstd`, leaving only glibc (`libc.so.6`, `libm.so.6`) dynamic.

---

## 3. Automatic HTTPS (ACME HTTP-01)

Any exact-host site without an explicit `tls(cert, key)` statement is eligible for automatic ACME HTTP-01 provisioning when `--acme-directory <url>` is configured:
- Generates and persists a P-256 account key (`<acme-dir>/account.key.pem`) and per-domain P-256 certificate keys.
- Implements RFC 8555 ES256 JWS signing, JWK SHA-256 thumbprints, DER PKCS#10 CSR generation with SAN extensions, order/authorization/challenge/finalize polling, and atomic PEM persistence (`<acme-dir>/<domain>/{cert,key}.pem`).
- Publishes key authorizations directly in-memory to the HTTP listener at `/.well-known/acme-challenge/<token>`.
- Checks certificate expiration via `x509.parse_der` and skips re-issuance whenever > 30 days remain; renews automatically in the background (hourly check) and hot-reloads the live TLS server.
- Supports `--acme-ca-cert <pem>` for testing against local Pebble or private CAs.

---

## 4. Config Grammar & Filename-to-Host Mapping

### Filename -> Host Pattern
Every `.js` file in `sites/` maps its stem (filename without `.js`) to a host pattern:

| Filename | Host Pattern | Meaning |
|---|---|---|
| `oddmint.com.js` | `oddmint.com` | Exact host match |
| `_client.oddmint.com.js` | `:client.oddmint.com` | Captures one DNS label into `client` |
| `_branch.preview.wird.dev.js` | `:branch.preview.wird.dev` | Multi-level pattern match |
| `_.js` | `*` | Catch-all for any host |

Leading `_` in a filename label denotes a named capture (`:name`) so filenames remain portable across all filesystems and shells without special characters. Captured labels are validated as single DNS labels (`[a-z0-9-]`, no dots or slashes), preventing path traversal when interpolated into `root("/srv/clients/:client")`.

### Statement-Style Grammar
The server prepends:
```js
import { root, alias, cache, redirect, header, tls, allow, get, post, put, del, route, json, html, text } from "server"
```

Supported statements:
- `root(path)` — Static file directory. Supports `:param` and `:host` interpolation for pattern sites.
- `alias(host_pattern)` — Additional exact or `:param` host that routes to this site.
- `cache(spec)` — Sets `Cache-Control` on static responses. Accepts readable durations (`"30s"`, `"10m"`, `"1h"`, `"7d"`), `"immutable"`, `"no-store"`, or a raw header value.
- `redirect(from, to, status?)` — Redirect rule (default `302`; supports `301`, `302`, `307`, `308`). Trailing `*` captures the path suffix and substitutes into `*` in `to`.
- `header(name, value)` — Adds a default response header to every response from this site.
- `tls(cert_pem_path, key_pem_path)` — Explicit PEM certificate chain and private key for HTTPS SNI. Omit on exact-host sites to use automatic ACME HTTP-01.
- `allow(fn)` — Host gatekeeper `(host) => boolean` for pattern and catch-all sites. Required before enabling on-demand TLS on `*`.
- `get(pattern, fn)`, `post(pattern, fn)`, `put(pattern, fn)`, `del(pattern, fn)`, `route(method, pattern, fn)` — Programmable HTTP routes. Patterns support exact paths (`/api/hello`), named segments (`/users/:id`), and trailing wildcards (`/files/*` -> `req.params.rest`).
- Response helpers: `json(data, status?)`, `html(str, status?)`, `text(str, status?)`.

### Handler Contract
```js
get("/users/:id", (req) => {
  // req = { method, path, query, host, params, headers, body }
  return json({ id: req.params.id, host: req.host })
})
```
Return values accepted:
- Object from `json()`, `html()`, `text()`, or custom `{ status, headers, body }`
- Shorthand `{ json: value, status? }`
- Plain string (200 `text/plain; charset=utf-8`)

---

## 5. Site Matching & Request Pipeline

Incoming requests extract the `Host` header (lowercased, port stripped). On HTTPS, TLS SNI selects the certificate while `Host` selects the site.

Precedence (most specific wins):
1. **Exact match** — primary domain or exact `alias()`.
2. **Pattern match** — `:name` label patterns, ranked by more literal labels first, then deterministic filename order.
3. **Catch-all** — `_.js` (`*`).

Pipeline (shared by HTTP/1.1, HTTPS/1.1, HTTP/2, and HTTP/3):
1. **ACME HTTP-01 fast path** — if path starts with `/.well-known/acme-challenge/` and matches an active token, return `200` with key authorization immediately.
2. **Parse & normalize host** from `Host` header and match site (missing -> `404`).
3. **Gatekeeper** — if `allow` is set, evaluate `allow(host)` inside the site's sandboxed VM (falsy -> `403`).
4. **Redirects** — evaluate native redirect rules in declaration order.
5. **Script routes** — evaluate compiled routes matching method + path; invoke matched Runnable closure under per-request limits.
6. **Static files** — interpolate `:host` / host `:param`s safely and serve via Blood's `http.serve_file` (`index.html`, MIME, `ETag`, `Last-Modified`, `Range`, `nosniff`, symlinks forbidden, `Cache-Control`) + gzip for compressible 256 B – 1 MiB bodies.
7. **Site headers** — apply any `header(name, value)` defaults not already set.
8. **Fallback** — `404 Not Found`.

---

## 6. Hot-Reload & Security Model

- **Hot-reload:** Background loop polls `sites/` (default 500 ms, `--reload-ms 0` to disable) tracking `(filename, mtime, size)`. Unchanged sites keep their live VM; modified files compile in isolation so broken edits never take down healthy sites. Swaps `SiteTable` and rebuilds `TlsServer` atomically.
- **Strict sandbox:** Sites run under `runnable.Host.Strict` with only the `server` capability module mounted. Per-VM limits: `max_steps` (100,000), `max_memory_bytes` (1 MiB), `max_call_depth` (64), `max_duration_ms` (50 ms).
- **Path traversal defense:** `http.serve_file` blocks `..` escapes and symlinks; captured host labels are restricted to `[a-z0-9-]`.

---

## 7. Roadmap

- **On-Demand TLS & Wildcard DNS-01:** On-demand certificate issuance for pattern/`*` sites (enforcing mandatory `allow()`), plus pluggable DNS-01 provider modules (Cloudflare, GoDaddy) for wildcard certificates.
- **Events, Caching & Purge Hooks:** Generic `on("request", fn)`, `on("response", fn)`, `on("error", fn)`, `on("file.changed", fn)`, and native response cache + `purge()` for incremental site generation.
- **Capabilities & Plugins:** Granted capability modules (`server/kv`, `server/db`, `server/fetch`, `schedule`/`cron`) and multi-file plugin hosting.
