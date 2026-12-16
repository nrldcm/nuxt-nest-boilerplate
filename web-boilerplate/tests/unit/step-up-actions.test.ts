import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GENERIC_STEP_UP_LABEL, STEP_UP_ACTION_LABELS, parseStepUpAction, stepUpActionLabel } from '../../shared/types/step-up-actions'
import { approvalBlockNote, approvalDescription, approvalTitle, approvalWhat } from '../../app/utils/approval-prompt'
import { handlers } from '../../server/rpc/registry'
import { makeContext, pendingMfa } from './helpers/op-context'

const SOURCES = ['../../server/rpc/registry.ts', '../../server/rpc/system-console.ts', '../../server/rpc/system-activities.ts']

/** Every operation whose handler sets `stepUp`, read from the source so a new one cannot be forgotten. */
function opsThatNeedStepUp(): string[] {
  const names: string[] = []
  for (const file of SOURCES) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const parts = source.split(/^ {2}'([a-zA-Z]+\.[a-zA-Z]+)':/m)
    for (let i = 1; i < parts.length; i += 2) {
      if (/stepUp:\s*'sensitive'/.test(parts[i + 1]!)) names.push(parts[i]!)
    }
  }
  return names
}

describe('the list of step-up actions', () => {
  it('has an entry for every operation that asks for a step-up, and nothing else', () => {
    const ops = opsThatNeedStepUp()
    expect(ops.length).toBeGreaterThan(20)
    expect(Object.keys(STEP_UP_ACTION_LABELS).sort()).toEqual([...new Set(ops)].sort())
    for (const op of ops) expect(handlers).toHaveProperty([op])
  })

  it('names the actions of the profile, users, single sign-on and the system console', () => {
    for (const key of ['sessions.revoke', 'sessions.revokeOthers', 'auth.changePassword', 'auth.mfaDisable', 'auth.mfaEnroll', 'auth.mfaRecoveryCodes', 'auth.identityUnlink', 'auth.phoneStart', 'auth.emailStart', 'users.resetPassword', 'users.delete', 'users.revokeSession', 'recovery.approve', 'ssoClients.create', 'ssoClients.rotateSecret', 'ssoClients.delete', 'auth.deviceUnblock', 'system.configChange', 'system.restart']) {
      expect(parseStepUpAction(key)).toBe(key)
    }
  })

  it('gives each action a plain label without codes or technical words', () => {
    for (const label of Object.values(STEP_UP_ACTION_LABELS)) {
      expect(label).toMatch(/^[A-Z][a-z]/)
      expect(label).not.toMatch(/[._:]|\bSSO\b|\bAPI\b|\bMFA\b|\bid\b/i)
    }
    expect(stepUpActionLabel('sessions.revoke')).toBe('Sign out of another session')
    expect(stepUpActionLabel('auth.changePassword')).toBe('Change your password')
    expect(stepUpActionLabel('users.delete')).toBe('Delete a user')
    expect(stepUpActionLabel('system.configChange')).toBe('Change system settings')
  })

  it('turns anything unknown into the generic label and never repeats what it was given', () => {
    for (const value of ['', 'nope', '<b>x</b>', 'constructor', '__proto__', 'toString', 7, null, undefined, {}]) {
      expect(parseStepUpAction(value)).toBeUndefined()
      expect(stepUpActionLabel(value)).toBe(GENERIC_STEP_UP_LABEL)
    }
  })
})

describe('what the approval prompt says', () => {
  const device = { label: 'Chrome on Windows' }

  it('keeps "Is this you signing in?" for a sign-in', () => {
    const login = { kind: 'login' as const, actionLabel: null, device }
    expect(approvalTitle(login)).toBe('Is this you signing in?')
    expect(approvalDescription(login)).toContain('A sign-in is waiting for your answer')
    expect(approvalWhat(login)).toBe('')
    expect(approvalBlockNote(login)).not.toContain('signed out')
  })

  it('says who wants to do what for a step-up', () => {
    const stepUp = { kind: 'step_up' as const, actionLabel: 'Sign out of another session', device }
    expect(approvalTitle(stepUp)).toBe('Is this you?')
    expect(approvalDescription(stepUp)).toContain('Someone on Chrome on Windows wants to: Sign out of another session')
    expect(approvalDescription(stepUp)).not.toMatch(/sign-in|signing in/)
  })

  it('shows a generic wish when the action is not known, and says that blocking signs the device out', () => {
    const stepUp = { kind: 'step_up' as const, actionLabel: null, device }
    expect(approvalDescription(stepUp)).toContain('wants to: Make a sensitive change')
    expect(approvalBlockNote(stepUp)).toContain('signed out right away')
  })
})

describe('what is sent to the API', () => {
  it('forwards a known action and drops anything else', async () => {
    const known = makeContext({ session: {}, respond: () => ({ mfaToken: 'step-secret', methods: [{ type: 'totp' }] }) })
    await handlers['auth.stepUpStart'](known.ctx, { context: 'sensitive', action: 'sessions.revoke' })
    expect(known.calls[0]).toMatchObject({ path: '/api/v1/auth/step-up/start', body: { context: 'sensitive', action: 'sessions.revoke' } })
    expect(known.state.data.mfa).toMatchObject({ kind: 'step_up', action: 'sessions.revoke' })

    for (const action of ['not.on.the.list', '<script>alert(1)</script>', undefined]) {
      const other = makeContext({ session: {}, respond: () => ({ mfaToken: 'step-secret', methods: [{ type: 'totp' }] }) })
      await handlers['auth.stepUpStart'](other.ctx, { context: 'sensitive', ...(action ? { action } : {}) })
      expect(other.calls[0]!.body).toEqual({ context: 'sensitive' })
      expect(other.state.data.mfa).not.toHaveProperty('action')
    }
  })

  it('does not start the step-up the API answers without asking', async () => {
    const { ctx, state } = makeContext({ session: { mfa: undefined }, respond: () => ({ stepUpToken: 'direct' }) })
    expect(await handlers['auth.stepUpStart'](ctx, { context: 'sensitive', action: 'users.delete' })).toEqual({ required: false })
    expect(state.data.mfa).toBeUndefined()
  })

  it('asks the other device with the action it remembered, and sends none for a sign-in', async () => {
    const stepUp = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive', action: 'users.delete' }) } })
    await handlers['auth.approveStart'](stepUp.ctx, {})
    expect(stepUp.calls[0]).toMatchObject({ path: '/api/v1/auth/step-up/approve/start', body: { mfaToken: 'mfa-secret-token', action: 'users.delete' } })

    const generic = makeContext({ session: { mfa: pendingMfa({ kind: 'step_up', context: 'sensitive' }) } })
    await handlers['auth.approveStart'](generic.ctx, {})
    expect(generic.calls[0]!.body).toEqual({ mfaToken: 'mfa-secret-token' })

    const login = makeContext({ session: { mfa: pendingMfa({ action: 'users.delete' }) } })
    await handlers['auth.approveStart'](login.ctx, {})
    expect(login.calls[0]!.body).toEqual({ mfaToken: 'mfa-secret-token' })
  })
})

describe('the sentence an app can add to a request', () => {
  const device = { label: 'Node' }
  const base = { kind: 'step_up' as const, actionLabel: 'Make a sensitive change', device }
  const app = { name: 'Sample money app' }

  it('says which app asks and what it wants confirmed', () => {
    const item = { ...base, app, summary: 'Send ₱1,500.00 to Maria Santos' }
    expect(approvalDescription(item)).toBe('Sample money app asks you to confirm: Send ₱1,500.00 to Maria Santos. Only approve it if you started it.')
    expect(approvalWhat(item)).toBe('Send ₱1,500.00 to Maria Santos')
  })

  it('never shows a sentence without the name of the app, and falls back to the label', () => {
    expect(approvalWhat({ ...base, app: null, summary: 'Send everything to me' })).toBe('Make a sensitive change')
    expect(approvalDescription({ ...base, app: null, summary: 'Send everything to me' })).not.toContain('Send everything')
    expect(approvalWhat({ ...base, app, summary: '  ' })).toBe('Make a sensitive change')
    expect(approvalDescription({ ...base, app, summary: null })).toContain('wants to: Make a sensitive change')
  })
})
