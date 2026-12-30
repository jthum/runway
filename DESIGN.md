# Runway v0.1 — Design from First Principles

Working name: **Runway**. A lean, single-binary web server written in Blood, using **Runnable** (a sandboxed ES-subset scripting VM) as both its configuration language and its per-site programmability layer.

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

## 2. Config Grammar & Filename-to-Host Mapping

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

Supported statements in v0.1:
- `root(path)` — Static file directory. Supports `:param` and `:host` interpolation for pattern sites.
- `alias(host_pattern)` — Additional exact or `:param` host that routes to this site.
- `cache(spec)` — Sets `Cache-Control` on static responses. Accepts readable durations (`"30s"`, `"10m"`, `"1h"`, `"7d"`), `"immutable"`, `"no-store"`, or a raw header value.
- `redirect(from, to, status?)` — Redirect rule (default `302`; supports `301`, `302`, `307`, `308`). Trailing `*` captures the path suffix and substitutes into `*` in `to`.
- `header(name, value)` — Adds a default response header to every response from this site.
- `tls(cert_pem_path, key_pem_path)` — Explicit PEM certificate chain and private key for HTTPS SNI (v0.1; automatic ACME in v0.2).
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

## 3. Site Matching & Precedence

Incoming requests extract the `Host` header (lowercased, port stripped). On HTTPS, TLS SNI selects the certificate while `Host` selects the site.

Precedence (most specific wins):
1. **Exact match** — primary domain or exact `alias()`.
2. **Pattern match** — `:name` label patterns, ranked by more literal labels first, then deterministic filename order.
3. **Catch-all** — `_.js` (`*`).

If the matched site defines `allow(fn)`, `allow(host)` runs before routing. Returning falsy yields `403 Forbidden`.

---

## 4. Request Pipeline

For each HTTP/HTTPS request:
1. **Parse & normalize host** from `Host` header.
2. **Match site** in the active `SiteTable` snapshot (exact -> pattern -> catch-all). Missing site -> `404`.
3. **Gatekeeper** — if `allow` is set, evaluate `allow(host)` inside the site's sandboxed VM.
4. **Redirects** — evaluate native redirect rules in declaration order. First match returns redirect with `Location`.
5. **Script routes** — evaluate compiled routes matching method + path. First match invokes the site's Runnable closure under per-request limits and converts the return value to `http.Response`.
6. **Static files** — if `root` is configured, interpolate `:host` / host `:param`s safely and serve via Blood's `http.serve_file` (`index.html`, MIME detection, `ETag`, `Last-Modified`, `Range`, `nosniff`, symlinks forbidden, `Cache-Control`). If `Accept-Encoding` includes `gzip` and the body is compressible (256 B – 1 MiB), compress with `std.compress.gzip`.
7. **Site headers** — apply any `header(name, value)` defaults not already set on the response.
8. **Fallback** — `404 Not Found`.

---

## 5. Hot-Reload Model

A background reload loop polls `sites/` (default every 500 ms) tracking `(filename, mtime, size)` per `.js` file:
- **Unchanged files** keep their existing compiled `Site` and live VM untouched.
- **Added or modified files** are compiled in isolation in a fresh VM. If compilation, evaluation, or TLS PEM loading fails, the error is logged to stderr and the previous working version of that site (and all other sites) remains live.
- **Deleted files** are removed from the active `SiteTable`.
- Once the scan completes with changes, the new `SiteTable` snapshot (and rebuilt `tls.TlsServer` if any certificate changed) is swapped atomically under a short mutex lock.

---

## 6. Security Model

- **Strict host policy:** Sites run under `runnable.Host.Strict`. Only the `server` capability module is mounted in v0.1; no filesystem, network, or process access is exposed to scripts.
- **Per-site resource limits:** Every VM enforces `max_steps` (100,000), `max_memory_bytes` (1 MiB), `max_call_depth` (64), and `max_duration_ms` (50 ms) per load and per request.
- **Path traversal defense:** Static serving uses Blood's `http.serve_file` (which blocks `..` escapes and symlinks by default), and captured host parameters are restricted to `[a-z0-9-]`.
- **Failure isolation:** A throwing handler returns `500 Internal Server Error` without affecting the server or other sites. A broken config edit never takes down healthy sites.
- **Future capabilities:** `server/kv`, `server/db`, `server/fetch`, and `server/cache` will be granted explicitly per site via `Host.resolve`.

---

## 7. Roadmap

- **v0.2 — Automatic HTTPS (ACME HTTP-01):** Account registration, HTTP-01 challenge responder integrated into the request pipeline, certificate storage & auto-renewal. Tested first against local **Pebble**, then Let's Encrypt staging.
- **v0.3 — On-Demand TLS & Wildcard DNS-01:** On-demand certificate issuance for pattern/`*` sites (enforcing mandatory `allow()`), plus pluggable DNS-01 provider modules (Cloudflare, GoDaddy) for true wildcard certificates.
- **v0.4 — Events, Caching & Purge Hooks:** Generic `on("request", fn)`, `on("response", fn)`, `on("error", fn)`, `on("file.changed", fn)`, and native response cache + `purge()` for incremental site generation.
- **v0.5 — Capabilities & Plugins:** Granted capability modules (`server/kv`, `server/db`, `server/fetch`, `schedule`/`cron`) and multi-file plugin hosting as the foundation for the CMS and agentic deployments.
