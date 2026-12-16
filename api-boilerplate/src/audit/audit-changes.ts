/**
 * Before and after values for the readable audit trail. Callers hand over plain values; this module makes
 * them safe to store (no secrets, no whole records, bounded size) and tells which fields really changed.
 */

/** Where the readable part of an audit entry lives inside `details`. */
export const TRAIL_KEY = 'trail';

export interface FieldChange {
  from: unknown;
  to: unknown;
}
export type FieldChanges = Record<string, FieldChange>;

/** Same pattern as the audit redaction: a field that looks like a secret never keeps its values. */
export const SECRET_FIELD = /pass|secret|token|code|hash|authorization/i;
export const REDACTED = '[REDACTED]';

const MAX_TEXT = 300;
const MAX_ITEMS = 50;

/** One plain value: text, number, true/false, empty, or a short list of those. */
export function plainValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => plainValue(typeof item === 'object' && item !== null ? JSON.stringify(item) : item));
  const json = JSON.stringify(value);
  return json.length > MAX_TEXT ? `${json.slice(0, MAX_TEXT - 1)}…` : json;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A list compared without regard to order: a role list does not change by being sorted differently. */
const sameSet = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) ? same([...a].map(String).sort(), [...b].map(String).sort()) : same(a, b);

/** The fields whose value really changed, with plain before and after values. Secret fields keep neither. */
export function diffFields(before: Record<string, unknown>, after: Record<string, unknown>, fields?: readonly string[]): FieldChanges {
  const result: FieldChanges = {};
  for (const field of fields ?? Object.keys(after)) {
    if (!(field in after)) continue;
    const from = plainValue(before[field]);
    const to = plainValue(after[field]);
    if (sameSet(from, to)) continue;
    result[field] = SECRET_FIELD.test(field) ? { from: REDACTED, to: REDACTED } : { from, to };
  }
  return result;
}

/** A single change built by hand (a status, a list of role names). */
export function change(from: unknown, to: unknown): FieldChange {
  return { from: plainValue(from), to: plainValue(to) };
}

/** Normalises changes the caller built, for storage. */
export function sanitizeChanges(changes: FieldChanges | undefined): FieldChanges | undefined {
  if (!changes) return undefined;
  // "Not set -> Not set" tells nobody anything; a secret that changed is kept, its values are hidden further down.
  const entries = Object.entries(changes)
    .filter(([field, c]) => SECRET_FIELD.test(field) || !sameSet(plainValue(c.from), plainValue(c.to)))
    .slice(0, 100);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(
    entries.map(([field, c]) => [field, SECRET_FIELD.test(field) ? { from: REDACTED, to: REDACTED } : { from: plainValue(c.from), to: plainValue(c.to) }]),
  );
}

/** "Maria Santos (maria@example.com)": how a person is named in an entry, whatever happens to them later. */
export function personLabel(user: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  if (name && user.email) return `${name} (${user.email})`;
  return name || user.email || '';
}

export function fullName(user: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  return [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email || '';
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Every leaf that differs between two nested settings objects, keyed by its dotted path ("signup.enabled"). */
export function flattenDiff(before: unknown, after: unknown, prefix: string): FieldChanges {
  const result: FieldChanges = {};
  const walk = (a: unknown, b: unknown, path: string) => {
    if (isObject(a) || isObject(b)) {
      const left = isObject(a) ? a : {};
      const right = isObject(b) ? b : {};
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) walk(left[key], right[key], `${path}.${key}`);
      return;
    }
    const from = plainValue(a);
    const to = plainValue(b);
    if (sameSet(from, to)) return;
    result[path] = SECRET_FIELD.test(path) ? { from: REDACTED, to: REDACTED } : { from, to };
  };
  walk(before, after, prefix);
  return result;
}
