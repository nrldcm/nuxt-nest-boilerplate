import type { Grant } from '#shared/types/api'
import { parseJsonObject, prettyJson } from './format'

export interface GrantRow {
  key: string
  permission: string
  conditionText: string
  fieldsText: string
  /** Something in the condition form is still missing. */
  problem?: string
}

let counter = 0

export function newRow(partial: Partial<GrantRow> = {}): GrantRow {
  counter += 1
  return { key: `row-${counter}`, permission: '', conditionText: '', fieldsText: '', ...partial }
}

export function rowsFromGrants(grants: Grant[]): GrantRow[] {
  return grants.map(grant => newRow({
    permission: grant.permission,
    conditionText: grant.condition ? prettyJson(grant.condition) : '',
    fieldsText: grant.fields?.join(', ') ?? ''
  }))
}

export type RowsResult = { ok: true, grants: Grant[] } | { ok: false, errors: Record<number, string> }

export function grantsFromRows(rows: GrantRow[]): RowsResult {
  const errors: Record<number, string> = {}
  const grants: Grant[] = []
  const seen = new Set<string>()

  rows.forEach((row, index) => {
    if (!row.permission) {
      errors[index] = 'Choose a permission'
      return
    }
    if (seen.has(row.permission)) {
      errors[index] = 'A permission may appear only once'
      return
    }
    seen.add(row.permission)
    if (row.problem) {
      errors[index] = `Finish the condition: ${row.problem}`
      return
    }

    const parsed = parseJsonObject(row.conditionText)
    if (!parsed.ok) {
      errors[index] = `Condition is not valid JSON: ${parsed.error}`
      return
    }
    const fields = row.fieldsText.split(',').map(f => f.trim()).filter(Boolean)
    grants.push({
      permission: row.permission,
      ...(parsed.value !== null ? { condition: parsed.value } : {}),
      ...(fields.length ? { fields } : {})
    })
  })

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, grants }
}
