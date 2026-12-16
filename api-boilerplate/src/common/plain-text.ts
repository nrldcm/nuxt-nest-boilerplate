/**
 * Text from outside the system that is shown to people as plain text: one line, no control characters, nothing that
 * looks like markup, no word that is or starts like an address (`https://…`, `www.…`, `name.example/…`).
 * The result is cut at `max` characters. Empty or not text gives null.
 */
const ADDRESS_WORD = /(?::\/\/|^www\.|^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#:].*)?$)/i;

export function plainText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    // Invisible characters and the ones that turn the reading direction around.
    .replace(/\p{Cf}+/gu, '')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => !ADDRESS_WORD.test(word))
    .join(' ');
  return text ? text.slice(0, max).trim() || null : null;
}
