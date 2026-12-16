import { test } from 'node:test'
import assert from 'node:assert/strict'
import { approveSummary, APPROVAL_ABOVE, canDecide, isApprover, needsApproval, sendSummary } from '../lib/rules.mjs'
import { formatMinor } from '../lib/money.mjs'
import { createCore, CoreError } from '../lib/core.mjs'
import { esc } from '../lib/ui/components.mjs'

test('exactly the limit is sent at once, one centavo more waits', () => {
  assert.equal(needsApproval(APPROVAL_ABOVE), false)
  assert.equal(needsApproval(APPROVAL_ABOVE + 1), true)
})

test('who may approve comes from the roles claim, and never the sender', () => {
  assert.equal(isApprover(['user', 'admin'], ['admin', 'manager']), true)
  assert.equal(isApprover(['user'], ['admin', 'manager']), false)
  assert.equal(canDecide({ roles: ['admin'], sub: 'a' }, { sender: 'b' }, ['admin']), true)
  assert.equal(canDecide({ roles: ['admin'], sub: 'a' }, { sender: 'a' }, ['admin']), false)
  assert.equal(canDecide({ roles: ['user'], sub: 'a' }, { sender: 'b' }, ['admin']), false)
})

test('the sentences the dashboard shows are plain', () => {
  assert.equal(sendSummary(150_000, 'Maria Santos', formatMinor), 'Send ₱1,500.00 to Maria Santos')
  assert.equal(approveSummary(750_000, 'Juan', 'Maria', formatMinor), 'Approve ₱7,500.00 from Juan to Maria')
})

test('the core client sends the person\'s token and the plain request, and turns errors into CoreError', async () => {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ url: String(url), init })
    return String(url).endsWith('/step-up/verify') ? Response.json({ message: 'Wrong code', errorCode: 'mfa_invalid' }, { status: 401 }) : Response.json({ mfaToken: 'm', methods: [{ type: 'approve' }] })
  }
  const core = createCore({ apiUrl: 'http://api.test', fetch })
  await core.start('TOKEN')
  await core.approveStart('TOKEN', 'm', 'Send ₱1,500.00 to Maria Santos')
  await core.notify('TOKEN', { to: 'sub-1', title: 'Hi', body: 'There' })
  await core.notify('TOKEN', { title: 'Mine', body: 'Only me' })
  assert.deepEqual(seen.map((s) => s.url), ['http://api.test/api/v1/auth/step-up/start', 'http://api.test/api/v1/auth/step-up/approve/start', 'http://api.test/api/v1/sso/notifications', 'http://api.test/api/v1/sso/notifications'])
  assert.equal(seen[0].init.headers.authorization, 'Bearer TOKEN')
  assert.deepEqual(JSON.parse(seen[0].init.body), { context: 'sensitive' })
  assert.deepEqual(JSON.parse(seen[1].init.body), { mfaToken: 'm', summary: 'Send ₱1,500.00 to Maria Santos' })
  assert.deepEqual(JSON.parse(seen[2].init.body), { to: 'sub-1', title: 'Hi', body: 'There', severity: 'info' })
  assert.equal('to' in JSON.parse(seen[3].init.body), false)
  await assert.rejects(core.verify('TOKEN', 'm', 'totp', '000000'), (error) => error instanceof CoreError && error.status === 401 && error.errorCode === 'mfa_invalid' && error.message === 'Wrong code')
})

test('text from people and apps is escaped before it reaches a page', () => {
  assert.equal(esc('<img src=x onerror="alert(1)">&\''), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;')
  assert.equal(esc(null), '')
})
