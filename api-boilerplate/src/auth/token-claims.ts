/** Issue time in milliseconds: `iat` has whole seconds, too coarse to compare with a revocation in the same second. */
export const ISSUED_AT_MS_CLAIM = 'iat_ms';
/** Set by the login pipeline when the second factor was an SMS or email code, which the library cannot record in `amr`. */
export const MFA_METHOD_CLAIM = 'mfa_via';
export const SESSION_ID_CLAIM = 'sid';
export const DEVICE_CLAIM = 'did';
