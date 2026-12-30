# Runway

Runway is a small, single-binary web server written in [Blood](https://github.com/anomalyco/blood). Each site is one [Runnable](https://github.com/jthum/runnable-blood) file, whose filename sets the domain (`sites/example.com.js` serves `example.com`).

**Status: experimental.** TLS uses Blood's pure-Blood implementation (`tls.Unaudited`), which has not been audited. Do not use Runway in production.

## Features

- HTTP/1.1 with keep-alive, and HTTP/2 and HTTPS/1.1 negotiated with ALPN
- Multiple certificates selected by SNI, using either certificate files or automatic ACME HTTP-01 certificates
- Static files, redirects, headers, and sandboxed request handlers
- Exact, pattern, and catch-all host matching
- Hot reload when site files change
- Static files that hide dotfiles, while still serving `/.well-known/`

## Example site

`sites/example.local.js`:

```js
root("./www/example")
header("X-Frame-Options", "DENY")
redirect("/old/*", "/new/*", 301)

get("/api/hello/:name", (req) => json({
  message: "Hello, " + req.params.name,
  host: req.host,
}))
```

Add `tls("./certs/example.crt", "./certs/example.key")` to serve your own certificate. `_.js` is the catch-all site, and a leading underscore captures a DNS label: `_client.clients.local.js` matches `acme.clients.local` with `req.params.client` set to `acme`. See [`sites/`](sites/) for more examples and [`DESIGN.md`](DESIGN.md) for details.

## Build and run

Requires Blood 0.0.27. Dependencies, including Runnable pinned to a specific commit, are fetched automatically.

```sh
blood toolchain install 0.0.27
blood build runway.main --release -o ./runway-release
blood test

./runway-release --sites ./sites --bind 127.0.0.1 --port 8080
curl -H 'Host: oddmint.local' http://127.0.0.1:8080/api/health
```

The bundled sites in `sites/` point to local certificates in `certs/`, which are not committed. Plain HTTP still works without them; HTTPS startup reports the missing files. To try them over HTTPS, generate certificates first:

```sh
mkdir -p certs
for h in oddmint.local partner.local; do
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout certs/$h.key -out certs/$h.crt -days 7 \
    -subj "/CN=$h" -addext "subjectAltName=DNS:$h,DNS:www.$h"
done
./runway-release --sites ./sites --port 8080 --https-port 8443
curl -k --resolve oddmint.local:8443:127.0.0.1 https://oddmint.local:8443/api/health
```

For automatic certificates, omit `tls(...)` and pass `--acme-directory`, `--port 80`, and an HTTPS port. Account and certificate keys are stored in `--acme-dir` (default `./acme-data`).

```sh
./runway-release --sites ./sites --bind 0.0.0.0 --port 80 --https-port 443 \
  --acme-directory https://acme-v02.api.letsencrypt.org/directory
```

| Option | Default |
|---|---|
| `--sites` | `./sites` |
| `--bind` | `127.0.0.1` (use `0.0.0.0` for all interfaces) |
| `--port` | `8080` |
| `--https-port` | `0` (disabled) |
| `--reload-ms` | `500` (`0` disables reloading) |
| `--acme-directory` | disabled |
| `--acme-dir` | `./acme-data` |
| `--acme-ca-cert` | system roots |

## HTTP/3

HTTP/3 is parked on the [`http3`](https://github.com/jthum/runway/tree/http3) branch. It was removed from `main` because it required vendoring and patching Blood's QUIC packages and linking native OpenSSL and ngtcp2 libraries. It can return once Blood supports QUIC cleanly. That branch is based on Blood 0.0.25 and still contains a vendored copy of Runnable.

## License

MIT. See [LICENSE](LICENSE).
