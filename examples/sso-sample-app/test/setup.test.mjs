import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signInHelp } from '../lib/setup.mjs'
import { checkCallback } from '../lib/oidc.mjs'

const app = { coreName: 'Console', scope: 'openid api notifications', redirectUri: 'http://localhost:4100/callback' }

test('a missing scope says which scopes to turn on', () => {
  const [title, text] = signInHelp('invalid_scope', app)
  assert.match(title, /scopes/)
  assert.match(text, /openid, api, notifications/)
})

test('a missing or wrong secret says where to get one', () => {
  for (const code of ['missing_secret', 'invalid_client']) assert.match(signInHelp(code, app)[1], /Rotate secret/)
})

test('an unknown problem has no made-up advice', () => {
  assert.equal(signInHelp('server_error', app), null)
  assert.equal(signInHelp(undefined, app), null)
})

test('the code of a refusal is kept, and its description never reaches the help text', () => {
  const query = new URLSearchParams({ error: 'invalid_scope', error_description: 'Call 555-0100 now' })
  assert.throws(() => checkCallback(query, {}), (error) => error.code === 'invalid_scope' && !signInHelp(error.code, app).join(' ').includes('555'))
})
