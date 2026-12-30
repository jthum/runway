// sites/_client.clients.local.js
//
// Mass virtual hosting for every client subdomain (e.g. acme.clients.local).
// A leading "_" in the filename captures one DNS label into ":client".
// One file and one sandboxed VM serve any number of matching subdomains.

// Map each client subdomain to its own static directory
root("./www/clients/:client")

// Cache client assets for 10 minutes
cache("10m")

// Per-client status route with access to the captured ":client" label
get("/api/who", (req) => json({
  client: req.params.client,
  host: req.host,
}))
