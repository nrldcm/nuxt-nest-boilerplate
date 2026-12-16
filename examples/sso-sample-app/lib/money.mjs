// Money is a whole number of centavos ("minor units"): 1,500.00 pesos is 150000. Never a decimal number.
// This file has no imports, so the server and the browser use the same code.

export const MAX_TRANSFER = 5_000_000 // ₱50,000.00

/** "₱1,500.00" from 150000. */
export function formatMinor(minor) {
  const abs = Math.abs(Math.trunc(minor))
  const pesos = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${minor < 0 ? '-' : ''}₱${pesos}.${String(abs % 100).padStart(2, '0')}`
}

/**
 * Turns what a person typed into centavos with string arithmetic: "1,500.5" is 150050.
 * Accepts a leading ₱, spaces and commas. Refuses letters, a minus sign, more than 2 decimals, zero and too much.
 */
export function parseAmount(text, max = MAX_TRANSFER) {
  const cleaned = String(text ?? '').replace(/[₱\s,]/g, '')
  if (cleaned === '') return { ok: false, message: 'Enter an amount, for example 1,500.00.' }
  if (cleaned.startsWith('-')) return { ok: false, message: 'The amount must be more than zero.' }
  const match = /^(\d{1,9})?(?:\.(\d{0,2}))?$/.exec(cleaned)
  if (!match || cleaned === '.') {
    return /^\d+\.\d{3,}$/.test(cleaned)
      ? { ok: false, message: 'Use at most 2 digits after the dot (centavos).' }
      : { ok: false, message: 'Use numbers only, for example 1,500.00.' }
  }
  const minor = Number(match[1] ?? '0') * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (minor <= 0) return { ok: false, message: 'The amount must be more than zero.' }
  if (minor > max) return { ok: false, message: `The most you can send at once is ${formatMinor(max)}.` }
  return { ok: true, minor }
}
