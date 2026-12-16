export const WHATS_NEW_SEEN_KEY = 'whats-new-seen'

/**
 * Whether the "New" dot shows: the version is not the one the person last looked at.
 * Someone who has never opened the page sees it too, so the page does not go unnoticed.
 */
export function hasNewVersion(current: string, seen: string | null | undefined): boolean {
  return !!current && seen !== current
}

/** "v1.0.0" from "1.0.0", whatever the way it was written. */
export function versionLabel(version: string): string {
  const trimmed = version.trim()
  return trimmed ? `v${trimmed.replace(/^v/i, '')}` : ''
}

export function releaseDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(date)
}
