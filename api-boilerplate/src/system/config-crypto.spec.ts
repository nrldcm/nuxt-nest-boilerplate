import { ConfigCrypto } from './config-crypto.js';

const KEY = 'a-master-key-that-is-at-least-thirty-two-bytes-long';

describe('ConfigCrypto', () => {
  const crypto = new ConfigCrypto(KEY);

  it('round-trips a value and never stores it in the clear', () => {
    const sealed = crypto.seal('hunter2-hunter2-hunter2', 'api:TOKEN');
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain('hunter2');
    expect(crypto.open(sealed, 'api:TOKEN')).toBe('hunter2-hunter2-hunter2');
  });

  it('seals the same value differently every time', () => {
    expect(crypto.seal('same', 'x')).not.toBe(crypto.seal('same', 'x'));
  });

  it('refuses a ciphertext moved to another row, tampered with, or opened with another key', () => {
    const sealed = crypto.seal('value-value-value', 'api:A');
    expect(() => crypto.open(sealed, 'api:B')).toThrow();
    expect(() => crypto.open(`${sealed.slice(0, -2)}AA`, 'api:A')).toThrow();
    expect(() => new ConfigCrypto('another-master-key-that-is-at-least-32-bytes!!').open(sealed, 'api:A')).toThrow();
    expect(() => crypto.open('v2.abc', 'api:A')).toThrow('Unsupported');
    expect(() => crypto.open('v1.abc', 'api:A')).toThrow('Corrupt');
  });

  it('fingerprints are stable, 8 hex characters, and depend on the master key', () => {
    expect(crypto.fingerprint('abc')).toMatch(/^[0-9a-f]{8}$/);
    expect(crypto.fingerprint('abc')).toBe(crypto.fingerprint('abc'));
    expect(crypto.fingerprint('abc')).not.toBe(crypto.fingerprint('abd'));
    expect(new ConfigCrypto('another-master-key-that-is-at-least-32-bytes!!').fingerprint('abc')).not.toBe(crypto.fingerprint('abc'));
  });

  it('shows the last 4 characters only for long values', () => {
    expect(crypto.hint('short-secret').last4).toBeNull();
    expect(crypto.hint('a-much-longer-secret-value').last4).toBe('alue');
    expect(JSON.stringify(crypto.hint('a-much-longer-secret-value'))).not.toContain('longer');
  });
});
