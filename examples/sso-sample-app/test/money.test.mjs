import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatMinor, MAX_TRANSFER, parseAmount } from '../lib/money.mjs'

test('amounts become whole centavos without decimal arithmetic', () => {
  const cases = [['1500', 150_000], ['1,500', 150_000], ['1,500.00', 150_000], ['1500.5', 150_050], ['1500.05', 150_005], ['₱ 1,500.50', 150_050], ['0.01', 1], ['.5', 50], ['19.99', 1999], ['4.35', 435], ['1.15', 115], ['1.', 100]]
  for (const [text, minor] of cases) assert.deepEqual(parseAmount(text), { ok: true, minor }, text)
})

test('what is wrong is said in plain words', () => {
  const message = (text) => parseAmount(text).message
  assert.match(message(''), /Enter an amount/)
  assert.match(message('abc'), /numbers only/)
  assert.match(message('1e3'), /numbers only/)
  assert.match(message('1.234'), /at most 2 digits/)
  assert.match(message('-5'), /more than zero/)
  assert.match(message('0.00'), /more than zero/)
  assert.equal(message('50,000.01'), 'The most you can send at once is ₱50,000.00.')
  assert.equal(parseAmount(String(MAX_TRANSFER / 100)).ok, true)
})

test('centavos are written as pesos', () => {
  assert.equal(formatMinor(0), '₱0.00')
  assert.equal(formatMinor(5), '₱0.05')
  assert.equal(formatMinor(150_000), '₱1,500.00')
  assert.equal(formatMinor(123_456_789), '₱1,234,567.89')
  assert.equal(formatMinor(-250), '-₱2.50')
})
