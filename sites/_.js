// sites/_.js
//
// Catch-all site ("*") for custom domains pointed at this server.
// Only matches when no exact host or ":param" pattern site matched first.

// Gatekeeper: only serve domains on our allowlist (required before on-demand TLS in v0.3)
const allowed = ["partner.local", "preview.local"]
allow((host) => allowed.includes(host))

// Explicit fallback certificate for local HTTPS SNI testing
tls("./certs/partner.local.crt", "./certs/partner.local.key")

root("./www/default")
cache("5m")

get("/api/site", (req) => json({
  mode: "catch-all",
  host: req.host,
}))
