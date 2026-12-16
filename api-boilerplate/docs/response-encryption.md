# Response-body encryption (v1)

Application-layer encryption of API response bodies, on top of TLS. The client sends a short-lived public key with each request; the API encrypts the response body to that key. Client keys rotate, so a leaked key exposes only the responses sent to it, and the API keeps no long-term decryption secret.

## Request

| Header | Value |
| --- | --- |
| `X-Response-Key` | base64url (no padding) of a JSON JWK: `{"kty":"EC","crv":"P-256","x":"…","y":"…","kid":"…"}` |
| `X-Request-Id` | Recommended. The API binds the encrypted response to it (`rid`). |

- `kid`: 8–64 characters, `[A-Za-z0-9_-]`.
- The header is at most 1024 characters.
- A JWK carrying a private part (`d`), any curve other than P-256, or a point not on the curve is rejected.
- The JWK has exactly the members `kty`, `crv`, `x`, `y` and `kid` (all required); `x` and `y` are 32-byte base64url coordinates (43 characters). Any other member is rejected.

## Response

The status code is unchanged. A response with a body is sent as:

- `Content-Type: application/jose; charset=utf-8`
- `Vary: X-Response-Key`
- Body: JWE compact serialization (RFC 7516), `BASE64URL(protected).` + empty encrypted key + `.BASE64URL(iv).BASE64URL(ciphertext).BASE64URL(tag)`.

Protected header:

```json
{ "alg": "ECDH-ES", "enc": "A256GCM", "kid": "<client kid>", "epk": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }, "cty": "json", "rid": "<X-Request-Id of this response>", "iat": 1797070000 }
```

- `epk` is a fresh ephemeral key pair per response.
- The content-encryption key is derived per RFC 7518 §4.6 (ECDH-ES direct key agreement):
  - Concat KDF with SHA-256, keydatalen 256.
  - AlgorithmID `"A256GCM"`.
  - PartyUInfo and PartyVInfo empty, since there is no `apu` or `apv`.
  - SuppPubInfo `0x00000100`.
- AES-256-GCM with a 96-bit random IV and a 128-bit tag. AAD is the ASCII of `BASE64URL(protected header)`.
- The plaintext is the original JSON body, UTF-8.
- An empty body (204 or HEAD) is sent as is, with nothing to encrypt.
- The body is buffered and encrypted as a whole, whichever way the server wrote it (JSON, stream or file), up to 16 MiB; beyond that, or if encryption fails, the response is a `500` JSON error that carries no body content.
- `cty` is `json` for JSON bodies. Any other body (the API sends none today) is encrypted too, with `cty` set to its media type.
- `Content-Length` is that of the JWE, `Vary: X-Response-Key` is set on every non-exempt response whether or not the header was sent.

The client must check that:

1. `Content-Type` is `application/jose`.
2. `alg` is exactly `ECDH-ES` and `enc` is exactly `A256GCM`.
3. `kid` names a key it holds (current or previous).
4. `rid` equals the `X-Request-Id` it sent.
5. `iat` is within ±120 s of its clock.

## Modes (`RESPONSE_ENCRYPTION`)

| Mode | Behaviour |
| --- | --- |
| `off` | The header is ignored; responses are plain JSON. |
| `optional` (default) | Encrypt when the header is present and valid. |
| `required` | Every request except the exempt paths below, without the header, gets `400` with `errorCode: "response_key_required"`. |

- An invalid header gets `400` with `errorCode: "invalid_response_key"` in `optional` and `required`. Both errors are plain JSON: there is no usable key to encrypt to.
- Always exempt (matched case-insensitively): `/api/health*`, `/api/metrics`, `/docs*` and CORS preflight.
- A client that expects encryption must reject plain responses (downgrade protection), except those two 400 errors and the bodiless `500` described above.

## Client key rotation

- Generate a P-256 key pair with a random `kid` every `RESPONSE_KEY_ROTATION_SECONDS` (default 300).
- Keep the previous pair for 60 s, for responses still in flight.
- Keep private keys in memory only, never exported or persisted.

## Test vector

RFC 7518 Appendix C (ECDH-ES key agreement) is the known-answer test for the KDF and agreement on both sides.
