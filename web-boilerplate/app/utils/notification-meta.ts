import type { NotificationCategory, NotificationCounts, NotificationSeverity } from '#shared/types/api'

export const SEVERITY_META: Record<NotificationSeverity, { label: string, icon: string, color: 'error' | 'warning' | 'info', edge: string, text: string }> = {
  critical: { label: 'Critical', icon: 'i-lucide-octagon-alert', color: 'error', edge: 'border-l-error', text: 'text-error' },
  warning: { label: 'Warning', icon: 'i-lucide-triangle-alert', color: 'warning', edge: 'border-l-warning', text: 'text-warning' },
  info: { label: 'Info', icon: 'i-lucide-info', color: 'info', edge: 'border-l-transparent', text: 'text-info' }
}

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  security: 'Security',
  account: 'Account',
  system: 'System',
  app: 'Apps'
}

export const ACTION_LABELS: Record<string, string> = {
  'not-me': 'This wasn\'t me',
  'review-devices': 'Review devices',
  'review-security': 'Review security settings'
}

export function badgeLabel(count: number): string {
  return count > 99 ? '99+' : String(Math.max(count, 0))
}

export const EMPTY_COUNTS: NotificationCounts = {
  inbox: { total: 0, unread: 0, bySeverity: { critical: 0, warning: 0, info: 0 }, byCategory: { security: 0, account: 0, system: 0, app: 0 } },
  archived: { total: 0 },
  all: { total: 0, unread: 0 }
}

export function changeLabel(key: string, value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'none'
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    return entries.map(([k, v]) => `${k}: ${changeLabel(k, v)}`).join(' / ')
  }
  if (value === null || value === undefined) return 'none'
  return `${value}`
}
