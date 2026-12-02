# Credential & Expression Security

## Encryption Vault (`server/security/crypto.ts`)
- Integration credentials are encrypted using **AES-256-GCM** with a 96-bit random IV and 128-bit authentication tag (`v1:<iv>:<tag>:<ciphertext>`).
- Passwords use per-user 16-byte random salts and `crypto.scryptSync` with constant-time `crypto.timingSafeEqual`.
- Workspace API keys (`fs_live_*`) and session tokens are stored exclusively as SHA-256 hashes.

## SSRF Defense (`server/security/ssrf.ts`)
- All outbound HTTP/webhook/Supabase calls pass through `assertSafeOutboundUrl`.
- Blocks `http`/`https` mismatch, `localhost`, `.internal`, `.localhost`, `.local`, loopback (`127.0.0.0/8`, `::1`), RFC1918 private subnets (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254.169.254`), and resolves DNS A/AAAA records prior to dispatch.

## Safe Expression Engine (`src/core/expression-engine.ts`)
- Custom lexer + recursive-descent parser; never invokes `eval`, `new Function`, or dynamic `vm` execution.
- Blocks property access on `__proto__`, `constructor`, and `prototype`.
- Restricts callable helpers strictly to a safe allowlist (`upper`, `lower`, `trim`, `len`, `round`, `floor`, `ceil`, `abs`, `coalesce`, `default`, `concat`, `replace`, `split`, `join`, `json`, `parseJson`, `now`, `toNumber`, `toString`, `toBoolean`, `contains`).
