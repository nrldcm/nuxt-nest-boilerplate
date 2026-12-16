import { z } from 'zod';

function hasControlChars(value: string, allowWhitespace = false): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .pipe(z.email({ message: 'must be a valid email address' }));

export const personNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((v) => !hasControlChars(v), 'must not contain control characters');

export const departmentSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9 ._-]*$/, 'letters, digits, spaces, dots, dashes and underscores only');

export const slugSchema = (max: number) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(max)
    .regex(/^[a-z][a-z0-9_-]*$/, 'lower-case letters, digits, dashes and underscores, starting with a letter');

export const descriptionSchema = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !hasControlChars(v, true), 'must not contain control characters');

export const PASSWORD_RULES =
  '12-128 characters with at least one lower-case letter, one upper-case letter, one digit and one symbol';

export const passwordSchema = z
  .string()
  .min(12, 'must be at least 12 characters')
  .max(128, 'must be at most 128 characters')
  .superRefine((value, ctx) => {
    const missing = [
      [/[a-z]/, 'a lower-case letter'],
      [/[A-Z]/, 'an upper-case letter'],
      [/\d/, 'a digit'],
      [/[^A-Za-z0-9]/, 'a symbol'],
    ]
      .filter(([pattern]) => !(pattern as RegExp).test(value))
      .map(([, label]) => label as string);
    if (missing.length > 0) ctx.addIssue({ code: 'custom', message: `must contain ${missing.join(', ')}` });
    if (/(.)\1{3,}/.test(value)) ctx.addIssue({ code: 'custom', message: 'must not repeat a character 4 times in a row' });
  })
  .describe(PASSWORD_RULES);

export function passwordContainsIdentity(password: string, email: string, ...names: string[]): boolean {
  const lowered = password.toLowerCase();
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  return [local, ...names.map((n) => n.toLowerCase())].some((part) => part.length >= 4 && lowered.includes(part));
}

export const isoDate = z.iso.datetime();
