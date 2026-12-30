// sites/oddmint.local.js
//
// Primary marketing site and lightweight API for oddmint.local.
// Filename sets the primary domain ("oddmint.local"); no imports or boilerplate needed.

// Serve static files from ./www/oddmint (index.html, ETag, Range, gzip)
root("./www/oddmint")

// Also serve the www subdomain from this same site
alias("www.oddmint.local")

// Cache static assets for one hour
cache("1h")

// Default security headers applied to every response
header("X-Frame-Options", "DENY")
header("Referrer-Policy", "strict-origin-when-cross-origin")

// Explicit TLS cert + key for local HTTPS (H1.1, H2, H3). Omit to use automatic ACME HTTP-01.
tls("./certs/oddmint.local.crt", "./certs/oddmint.local.key")

// Preserve old blog links with a permanent wildcard redirect
redirect("/old-blog/*", "/blog/*", 301)

// Dynamic JSON health check (only matched routes invoke the site's sandboxed VM)
get("/api/health", (req) => json({
  ok: true,
  host: req.host,
  path: req.path,
}))

// Dynamic greeting with a named path parameter
get("/api/hello/:name", (req) => json({
  message: "Hello, " + req.params.name + "!",
  host: req.host,
}))

// Echo endpoint for POST requests
post("/api/echo", (req) => json({
  received: req.body,
  length: req.body.length,
}))
