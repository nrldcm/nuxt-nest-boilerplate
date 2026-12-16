// Prints a new SSO_SIGNING_KEYS entry: a P-256 key that signs ID tokens with ES256.
// To rotate, put the new entry first and keep the old one after it until the ID tokens it signed have expired:
//   SSO_SIGNING_KEYS=<new entry>,<old entry>
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const kid = process.argv[2] ?? `sso-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
if (!/^[A-Za-z0-9_-]{1,32}$/.test(kid)) {
  console.error('The kid must be 1-32 letters, digits, dashes or underscores.');
  process.exit(1);
}
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const der = privateKey.export({ format: 'der', type: 'pkcs8' });
console.log(`${kid}:${Buffer.from(der).toString('base64url')}`);
