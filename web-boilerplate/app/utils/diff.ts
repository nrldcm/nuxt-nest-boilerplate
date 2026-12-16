export interface DiffRow {
  key: string
  before: unknown
  after: unknown
  changed: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function row(key: string, before: unknown, after: unknown): DiffRow {
  return { key, before, after, changed: !same(before, after) }
}

export function buildDiff(details: Record<string, unknown> | null | undefined): DiffRow[] | null {
  if (!details) return null

  const changed = details.changed
  if (isRecord(changed) && Object.values(changed).every(entry => isRecord(entry) && 'from' in entry && 'to' in entry)) {
    return Object.entries(changed).map(([key, entry]) => {
      const pair = entry as { from: unknown, to: unknown }
      return row(key, pair.from, pair.to)
    })
  }

  if ('from' in details && 'to' in details) {
    return [row('value', details.from, details.to)]
  }

  if (isRecord(details.before)) {
    const patch = isRecord(details.after) ? details.after : isRecord(details.changes) ? details.changes : null
    if (patch) {
      return Object.keys(patch).map(key => row(key, (details.before as Record<string, unknown>)[key], patch[key]))
    }
  }

  return null
}
