# Request signing (v1)

Lets the API accept requests only from trusted callers, such as the web app's server (BFF). Each request carries an HMAC-SHA256 signature made with a shared key. Anything without a valid signature (curl, scripts, bots, headless browsers) gets `401`.

Signing complements network isolation, it doesn't replace it. In production, keep the API on a private network as well.

## Keys

- `REQUEST_SIGNING_KEYS` on the API: a comma-separated list of `kid:secret` pairs.
  - `kid` is 1–32 characters, `[A-Za-z0-9_-]`.
  - `secret` is base64url of at least 32 random bytes.
  - Every listed key is accepted.
- The client signs with one key: `kid` plus `secret`.
- Rotate without downtime:
  1. Add the new key to the API list and deploy.
  2. Switch the client to the new key.
  3. Remove the old key from the API.

## Request headers

| Header | Value |
| --- | --- |
| `X-Signature-Key-Id` | the `kid` |
| `X-Signature-Timestamp` | Unix time in seconds, as decimal digits |
| `X-Signature-Nonce` | base64url of 16 random bytes (22 characters), unique per request |
| `X-Signature` | base64url (no padding) of `HMAC-SHA256(secret, canonical)` |

## Canonical string

The lines below, joined with `\n` and with no trailing newline:

```
v1
<METHOD in upper case>
<request target exactly as sent: path plus query string, e.g. /api/v1/users?page=2>
<X-Signature-Timestamp>
<X-Signature-Nonce>
<X-Request-Id value, or empty>
<X-Response-Key value, or empty>
<lower-case hex SHA-256 of the raw body bytes; of the empty string when there is no body>
```

Including `X-Response-Key` stops anyone on the path from swapping in their own response-encryption key without breaking the signature.

## API checks (`REQUEST_SIGNING`)

| Mode | Behaviour |
| --- | --- |
| `off` (default) | The headers are ignored. Swagger "try it out" works. |
| `required` | Every non-exempt request must pass every check below. |

`required` is recommended in production when the only caller is a BFF.

1. All four headers are present and well formed, and `kid` is known.
2. The timestamp is within ±30 s of the server clock.
3. The nonce has not been seen in the last 60 s. The default store is in memory per instance; with several instances behind a load balancer, use a shared store.
4. The signature is checked in constant time against the raw body bytes.

Any failure returns `401` with `errorCode: "invalid_signature"` and the same message for every reason. Exempt paths: `/api/health*`, `/api/metrics` (it has its own token) and `/docs*`.

## Notes for implementers

- Hash the exact bytes you put on the wire. Re-serializing the JSON (whitespace, key order) breaks the signature.
- The target is the raw request target, query string included, in the same spelling you send (no re-encoding, no reordering).
- `X-Request-Id` and `X-Response-Key` go into the canonical string only if you send them; send them unchanged.
- Use a new nonce for every request, including retries.
- Every check failure returns the same `401` body (`errorCode: "invalid_signature"`, `requestId` included). When `X-Response-Key` is valid the `401` is encrypted like any other response.
- Requests whose JSON body is malformed or over `BODY_LIMIT` are rejected by the body parser (`400`/`413`) before the signature is checked.
- Non-JSON bodies are not read by the API; a body that is not parsed as JSON counts as empty for the body hash.
- Preflight (`OPTIONS`) requests are not signed. CORS allows the four signature headers.
- The request audit log never stores `X-Signature`.
- Reference implementation: `signRequest()` in `src/common/crypto/request-signing.ts`.

## Test vectors

Secret (base64url of the 32 bytes `00 01 02 … 1f`): `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8`, kid `k1`, nonce (base64url of `00 01 … 0f`) `AAECAwQFBgcICQoLDA0ODw`, timestamp `1700000000`.

Vector 1, with a body, a request id and a response key. The body is the 25 bytes `{"email":"a@example.com"}`.

```
v1
POST
/api/v1/users?page=2
1700000000
AAECAwQFBgcICQoLDA0ODw
req-0123456789
eyJrdHkiOiJFQyJ9
7f777fc16f227ee680879e727d3570771de182ef1de65af190f52b4dc878e6ed
```

`X-Signature: oTIXmAUOTs3e_kXRycaImJcro9WQ1Xb8wM6FYGKlG9E`

Vector 2, no body, no request id, no response key (the last three lines are empty, empty, and the SHA-256 of the empty string):

```
v1
GET
/api/v1/auth/me
1700000000
AAECAwQFBgcICQoLDA0ODw


e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

`X-Signature: 5eQxZDEuome1yxiDJmxX471f6WRQrbHMrzA4gNH1l18`
