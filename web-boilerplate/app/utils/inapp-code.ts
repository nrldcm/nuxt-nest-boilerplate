/** "123456" shown as "123 456". Anything that is not 6 digits is shown as it is. */
export function groupCode(code: string): string {
  return /^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

/** The same code for a screen reader: digit by digit, in two groups, so it is not read as "one hundred twenty-three thousand". */
export function spokenCode(code: string): string {
  return /^\d{6}$/.test(code) ? `${code.slice(0, 3).split('').join(' ')}, ${code.slice(3).split('').join(' ')}` : code
}

/** Whole seconds left until `expiresAt` (a clock time in ms), never below 0. */
export function codeSecondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

/** How full the countdown bar is, from 0 to 100. */
export function remainingPercent(left: number, period: number): number {
  return period > 0 ? Math.min(100, Math.max(0, Math.round((left / period) * 100))) : 0
}
