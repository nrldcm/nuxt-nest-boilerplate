export const PASSWORD_MIN = 12
export const PASSWORD_MAX = 128

export interface PasswordRule {
  id: string
  label: string
  met: boolean
}

const RULES: ReadonlyArray<{ id: string, label: string, test: (value: string) => boolean }> = [
  { id: 'length', label: `At least ${PASSWORD_MIN} characters`, test: v => v.length >= PASSWORD_MIN },
  { id: 'lower', label: 'A lower-case letter', test: v => /[a-z]/.test(v) },
  { id: 'upper', label: 'An upper-case letter', test: v => /[A-Z]/.test(v) },
  { id: 'digit', label: 'A digit', test: v => /\d/.test(v) },
  { id: 'symbol', label: 'A symbol', test: v => /[^A-Za-z0-9]/.test(v) },
  { id: 'repeat', label: 'No character 4 times in a row', test: v => !/(.)\1{3,}/.test(v) }
]

export function passwordRules(value: string): PasswordRule[] {
  return RULES.map(({ id, label, test }) => ({ id, label, met: value.length > 0 && test(value) }))
}

export function passwordIssues(value: string): string[] {
  const issues: string[] = []
  if (value.length < PASSWORD_MIN) issues.push(`must be at least ${PASSWORD_MIN} characters`)
  if (value.length > PASSWORD_MAX) issues.push(`must be at most ${PASSWORD_MAX} characters`)
  const missing = [
    [/[a-z]/, 'a lower-case letter'],
    [/[A-Z]/, 'an upper-case letter'],
    [/\d/, 'a digit'],
    [/[^A-Za-z0-9]/, 'a symbol']
  ].filter(([pattern]) => !(pattern as RegExp).test(value)).map(([, label]) => label as string)
  if (missing.length > 0) issues.push(`must contain ${missing.join(', ')}`)
  if (/(.)\1{3,}/.test(value)) issues.push('must not repeat a character 4 times in a row')
  return issues
}

export type PasswordStrength = 0 | 1 | 2 | 3 | 4

export interface PasswordScore {
  score: PasswordStrength
  label: 'Too weak' | 'Weak' | 'Fair' | 'Good' | 'Strong'
  valid: boolean
}

const LABELS: PasswordScore['label'][] = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong']

export function scorePassword(value: string, personal: readonly string[] = []): PasswordScore {
  if (!value) return { score: 0, label: LABELS[0]!, valid: false }
  const valid = passwordIssues(value).length === 0
  const lowered = value.toLowerCase()
  const echoesIdentity = personal.some(part => part.trim().length >= 4 && lowered.includes(part.trim().toLowerCase()))
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(value)).length
  const distinct = new Set(value).size
  let score = 0
  if (value.length >= 8) score++
  if (valid) score++
  if (valid && value.length >= 16 && distinct >= 8) score++
  if (valid && value.length >= 20 && classes === 4 && distinct >= 12) score++
  if (!valid) score = Math.min(score, 1)
  if (echoesIdentity) score = Math.min(score, 1)
  const capped = Math.max(0, Math.min(4, score)) as PasswordStrength
  return { score: capped, label: LABELS[capped]!, valid: valid && !echoesIdentity }
}
