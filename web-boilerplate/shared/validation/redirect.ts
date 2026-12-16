// Tabs, newlines and other control characters are dropped by URL parsers, so "/\t/evil.example" would become "//evil.example".
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\\]/

export function safeRedirect(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !FORBIDDEN.test(value) ? value : '/'
}

/** Same-origin targets served by server routes rather than pages (single sign-on): reached with a full navigation. */
export function isServerRoute(path: string): boolean {
  return path.startsWith('/oauth2/')
}
