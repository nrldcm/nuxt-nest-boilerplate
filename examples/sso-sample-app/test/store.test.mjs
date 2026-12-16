import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppError, openStore } from '../lib/store.mjs'
import { START_BALANCE } from '../lib/rules.mjs'

function setup() {
  const store = openStore(':memory:')
  for (const [sub, name, roles] of [['ana', 'Ana Santos', ['user']], ['ben', 'Ben Cruz', ['user']], ['cy', 'Cy Admin', ['admin']]]) store.rememberPerson({ sub, name, email: `${sub}@x.test`, roles })
  return store
}
const key = (n) => `request-key-${String(n).padStart(8, '0')}`
const code = (fn) => { try { fn() } catch (error) { return error instanceof AppError ? error.code : error.message } return null }

test('a new person gets the starting balance once', () => {
  const store = setup()
  assert.equal(store.balance('ana'), START_BALANCE)
  store.rememberPerson({ sub: 'ana', name: 'Ana S.', email: null, roles: ['user'] })
  assert.equal(store.balance('ana'), START_BALANCE)
  assert.equal(store.person('ana').name, 'Ana S.')
})

test('a transfer up to the limit moves the money at once', () => {
  const store = setup()
  const { transfer } = store.send({ sender: 'ana', recipient: 'ben', amount: 150_000, note: 'Lunch', key: key(1) })
  assert.equal(transfer.status, 'sent')
  assert.equal(store.balance('ana'), START_BALANCE - 150_000)
  assert.equal(store.balance('ben'), START_BALANCE + 150_000)
})

test('the same request key returns the first transfer and never a second', () => {
  const store = setup()
  const first = store.send({ sender: 'ana', recipient: 'ben', amount: 10_000, key: key(2) })
  const again = store.send({ sender: 'ana', recipient: 'ben', amount: 10_000, key: key(2) })
  assert.equal(again.replayed, true)
  assert.equal(again.transfer.id, first.transfer.id)
  assert.equal(store.balance('ana'), START_BALANCE - 10_000)
  assert.equal(code(() => store.send({ sender: 'ana', recipient: 'ben', amount: 20_000, key: key(2) })), 'key')
  assert.equal(store.history('ana').length, 1)
})

test('nobody can overdraw, however many transfers are tried', () => {
  const store = setup()
  let sent = 0
  for (let i = 0; i < 8; i += 1) {
    const result = code(() => store.send({ sender: 'ana', recipient: 'ben', amount: 300_000, key: key(10 + i) }))
    if (result === null) sent += 1
    else assert.equal(result, 'funds')
  }
  assert.equal(sent, 3)
  assert.equal(store.balance('ana'), START_BALANCE - 900_000)
  assert.equal(store.history('ana').length, 3) // a refused transfer leaves no row behind
})

test('a transfer above the limit holds the money until someone else decides', () => {
  const store = setup()
  const { transfer } = store.send({ sender: 'ana', recipient: 'ben', amount: 750_000, key: key(30) })
  assert.equal(transfer.status, 'waiting')
  assert.equal(store.balance('ana'), START_BALANCE - 750_000)
  assert.equal(store.balance('ben'), START_BALANCE)
  assert.equal(store.onHold('ana'), 750_000)
  assert.deepEqual(store.waiting('ana'), [])
  assert.equal(store.waiting('cy').length, 1)

  assert.equal(code(() => store.decide(transfer.id, { by: 'ana', approve: true })), 'decided') // not your own
  assert.equal(store.decide(transfer.id, { by: 'cy', approve: true }).status, 'sent')
  assert.equal(store.balance('ben'), START_BALANCE + 750_000)
  assert.equal(code(() => store.decide(transfer.id, { by: 'cy', approve: true })), 'decided') // only one decision wins
  assert.equal(store.balance('ben'), START_BALANCE + 750_000)
  assert.equal(store.onHold('ana'), 0)
})

test('rejecting gives the money back with the reason', () => {
  const store = setup()
  const { transfer } = store.send({ sender: 'ana', recipient: 'ben', amount: 600_000, key: key(40) })
  const done = store.decide(transfer.id, { by: 'cy', approve: false, reason: 'Too much' })
  assert.deepEqual([done.status, done.reason], ['rejected', 'Too much'])
  assert.equal(store.balance('ana'), START_BALANCE)
  assert.equal(store.balance('ben'), START_BALANCE)
})

test('the people who may be told about a waiting transfer are the approvers who signed in here', () => {
  const store = setup()
  assert.deepEqual(store.approvers(['admin', 'manager'], 'ana'), ['cy'])
  assert.deepEqual(store.approvers(['admin'], 'cy'), [])
})

test('refuses yourself and people who never signed in', () => {
  const store = setup()
  assert.equal(code(() => store.send({ sender: 'ana', recipient: 'ana', amount: 100, key: key(50) })), 'self')
  assert.equal(code(() => store.send({ sender: 'ana', recipient: 'nobody', amount: 100, key: key(51) })), 'recipient')
})
