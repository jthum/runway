# Upstream Patch Proposal: Multi-Certificate SNI & Live Hot-Swap for `pkg/quic`

## Motivation
`pkg/quic` v0.0.25 accepts only a single `cert_pem` / `key_pem` pair in `ServerConfig`, with no SNI selection callback and no way to install, rotate, or remove certificates on a running `quic.Server`. Multi-tenant HTTP/3 servers (and automatic ACME provisioning/renewal) require per-hostname certificate selection and zero-downtime certificate rotation.

## Summary of Changes

### 1. Native C shim (`quic_shim.c`)
- Added a thread-safe (`pthread_rwlock_t`) SNI certificate table (`bq_sni_entry[]`) to `bq_tls_ctx`, keyed by lowercased hostname pattern:
  - exact hostname (`"example.com"`)
  - single-label wildcard (`"*.example.com"`, preferring longest suffix)
  - default fallback (`""` or `"*"`)
- Extracted `bq_build_server_ssl_ctx()` so every per-host `SSL_CTX` shares identical TLS 1.3 pinning, buffer-release/session-cache settings, and ALPN selection callback.
- Registered `SSL_CTX_set_tlsext_servername_callback` (`bq_sni_select_cb`) on the base `SSL_CTX`, switching the handshake's `SSL*` via `SSL_set_SSL_CTX(ssl, chosen)`. Because OpenSSL increments the chosen `SSL_CTX` reference count on `SSL_set_SSL_CTX`, replacing or removing an entry safely `SSL_CTX_free`s the old context without affecting in-flight or established connections.
- Allowed `blood_quic_tls_server_new` to accept empty `cert_pem`/`key_pem` (both zero-length) so servers can bind before ACME issues initial certificates and populate them live via `set_cert`.
- Added two narrow exported C symbols:
  - `blood_quic_tls_server_set_cert(tls_ctx, host, host_len, cert_pem, cert_len, key_pem, key_len, err_buf, err_cap, err_len)`
  - `blood_quic_tls_server_remove_cert(tls_ctx, host, host_len)`

### 2. Blood API (`types.blood`, `ffi.blood`, `conn.blood`, `endpoint.blood`, `package.blood`)
- Added `pub struct ServerCert { pub host: str, pub cert_pem: std.bytes.Bytes, pub key_pem: std.bytes.Bytes }`.
- Added `pub certs: Vec<ServerCert> = []` to `ServerConfig` and defaulted `cert_pem`/`key_pem` to empty `Bytes`, preserving 100% source compatibility with existing single-cert callers.
- Added `ServerTlsCtx.set_cert`, `ServerTlsCtx.remove_cert`, `Server.set_cert`, and `Server.remove_cert`.
- (Companion `pkg/http/h3` pass-through: `Server.set_cert` / `Server.remove_cert` delegating directly to `s.qsrv`.)

## Upstreamability & Compatibility
- Zero breaking changes: existing `ServerConfig { cert_pem, key_pem, alpn }` callers continue to work unchanged.
- Zero new external dependencies: uses standard OpenSSL `SSL_CTX_set_tlsext_servername_callback` / `SSL_set_SSL_CTX` and POSIX `pthread_rwlock_t` (already included in `quic_shim.c`).
- Small footprint: ~170 lines in `quic_shim.c` and ~60 lines across the Blood wrappers.
