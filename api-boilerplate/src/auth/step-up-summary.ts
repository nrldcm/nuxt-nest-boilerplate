import { plainText } from '../common/plain-text.js';

/**
 * A short sentence about a step-up request from a single sign-on app ("Send ₱1,500.00 to Maria Santos"). The app
 * writes it, the dashboard shows it as "<app name> asks you to confirm: <sentence>". The name comes from the app's
 * registration, never from the request, and the sentence is shown only with that name, so it cannot pass for a
 * message from the system itself. Plain text on one line, no links, at most 120 characters (see plainText).
 */
export const MAX_SUMMARY = 120;

export const cleanSummary = (value: unknown): string | null => plainText(value, MAX_SUMMARY);
