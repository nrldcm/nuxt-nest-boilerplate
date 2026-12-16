/** Escapes a LIKE pattern for use with `ESCAPE '!'`, which behaves the same on every supported database. */
export function escapeLike(value: string): string {
  return value.replace(/[!%_[]/g, (c) => `!${c}`);
}
