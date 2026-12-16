import { describe, expect, it } from 'vitest'
import type { PendingApproval } from '#shared/types/identity-spec'
import { currentApproval, liveApprovals } from '../../app/utils/approval-prompt'

const NOW = Date.parse('2026-12-15T10:00:00Z')
const request = (id: string, secondsLeft: number, code: string) => ({ id, code, expiresAt: new Date(NOW + secondsLeft * 1000).toISOString() }) as PendingApproval

describe('several sign-ins waiting at once', () => {
  const items = [request('newest', 100, '111111'), request('older', 60, '222222'), request('gone', -1, '333333')]

  it('keeps each one separate, with its own code', () => {
    expect(liveApprovals(items, 0, NOW).map(item => item.code)).toEqual(['111111', '222222'])
  })

  it('shows the newest first, and the one the person moved to while it is live', () => {
    expect(currentApproval(items, 0, NOW)?.id).toBe('newest')
    expect(currentApproval(items, 0, NOW, 'older')?.code).toBe('222222')
    expect(currentApproval(items, 0, NOW, 'gone')?.id).toBe('newest')
    expect(currentApproval(items, 0, NOW + 70_000, 'older')?.id).toBe('newest')
  })
})
