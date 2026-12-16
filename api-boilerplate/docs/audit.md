# Audit trail and retention

Two kinds of people read audit data: administrators and auditors who want to know who changed what, and developers who want the raw events. The API and the web app keep them apart.

| Page (web) | Address | API | Permission | What it is |
| --- | --- | --- | --- | --- |
| Audit trail | `/audit-trail` | `GET /audit-trail/changes` | `audit-trail:read` | Changes in plain words, one sentence each, with the before and after of every field |
| Audit logs | `/audit-logs` | `GET /audit-trail` | `audit-trail:read` | The raw events (the former audit trail page): actions, resources, request ids, details |
| Request logs | `/request-logs` | `GET /audit-logs` | `audit-logs:read` | Every HTTP request (the former request logs page) |

Old links keep working when they carry the filters of the old page: `/audit-logs?statusClass=5xx` opens `/request-logs?statusClass=5xx`, and `/audit-trail?resourceType=users` opens `/audit-logs?resourceType=users`.

## What is recorded

`AuditService.record()` takes three optional fields next to the existing `details`:

- `changes`: `{ field: { from, to } }` with plain values, only for the fields that changed (`diffFields()` in `src/audit/audit-changes.ts` builds it). Fields that did not change are never listed. Never a whole record. A field that looks like a secret (`pass`, `secret`, `token`, `code`, `hash`, `authorization`) keeps neither value: the entry only says it changed. Role and permission ids become names; policy conditions read "Limited by conditions".
- `targetLabel`: how the target was named at that moment ("Maria Santos (maria@example.com)", a role name, "Password sign-in"), so an entry still reads right after a rename or a delete.
- `actorName`: the actor's name at that moment. When it is not given it is looked up once from the actor's id (inside the caller's transaction when there is one) and cached for a minute.

They are stored next to the existing details as `details.trail = { actor, target, changes }`. No table or column changed, so there is no migration. Entries written before this existed have no `trail`; the readable view reads their old `details` (status `from`/`to`, role lists, `changed`, settings `before`/`after`) and falls back to the current name of the person.

Recorded this way: user create, update, status, roles, delete, password reset, unlock, sessions ended, MFA reset, sign-up approve and reject; role create, update, grants and delete; policy create, update and delete; settings sections, feature switches, maintenance and retention; connected (SSO) apps; devices and own sessions; System console changes; planned activities.

## The readable trail

`GET /api/v1/audit-trail/changes` returns a page (`page`, `limit`, `total`, `totalPages`) of:

```json
{
  "id": "…",
  "summary": "Juan Dela Cruz updated Maria Santos's account: Department Sales → Marketing",
  "action": "users:update",
  "actionLabel": "Account updated",
  "actor": { "id": "…", "name": "Juan Dela Cruz" },
  "target": { "type": "users", "typeLabel": "Account", "id": "…", "label": "Maria Santos (maria@example.com)" },
  "changes": [{ "field": "department", "label": "Department", "from": "Sales", "to": "Marketing", "secret": false }],
  "at": "2026-12-15T09:30:00.000Z",
  "ip": "203.0.113.7",
  "device": "Chrome on Windows",
  "outcome": "success"
}
```

Filters: `person` (part of a name or email, matches the actor or the target), `personId`, `type` (`users`, `roles`, `policies`, `settings`, `sso-clients`, `system`), `action`, `outcome`, `from`, `to`. Newest first. It is scoped exactly like `GET /audit-trail`: a grant with a condition on `actorId`, `action` or `resourceType` limits what is listed. `GET /audit-trail/filters` returns the kinds, the actions with plain labels, and the retention in days.

The entry for a new sign-up names the new person. The readable trail lists the changes (accounts, roles, policies, settings, connected apps and the system, and refused attempts at them). Sign-ins, verification steps, devices and other security events belong to the audit logs.

## Retention

Settings, Data retention (`GET /settings` returns `retention`, `PUT /settings/retention` changes it):

| Setting | Default | Covers |
| --- | --- | --- |
| `retention.auditTrailDays` | 365 (`AUDIT_TRAIL_RETENTION_DAYS`) | Changes: entries whose action starts with `users:`, `roles:`, `policies:`, `settings:`, `sso-clients:`, `system:` or `audit:` |
| `retention.auditLogsDays` | 90 (`AUDIT_LOG_RETENTION_DAYS`) | Security events in `audit_trail` (everything else, such as `auth:` and `sso:`) and the HTTP request logs in `audit_logs` |

Each is `0` (keep forever) or 90 to 3650 whole days. The environment variables are the defaults until Settings stores a value, and the environment schema refuses anything below 90 other than 0. Changing retention needs `settings:update` and a recent step-up check, and is itself an audit trail entry with the before and after.

`AuditRetentionService` runs hourly (and a minute after start). Every run it reads the current setting, takes a database lease (`audit-retention`, the same `scheduler_leases` table the planned activities use) so only one instance works, and deletes expired rows in batches of 1 000, at most 100 batches per run. It never deletes anything newer than 90 days, whatever the setting or the environment says. When it deleted something it records `audit:retention-purge` with the counts.

The web pages say it: "Entries older than N days are deleted automatically" (or "are kept forever").

## Adding a module

A new module gets readable entries with one call per change. Use `<module>:<verb>` as the action and the module name as `resourceType`:

```ts
await this.audit.record({
  action: 'invoices:update', outcome: 'success', actorId: actor.id,
  resourceType: 'invoices', resourceId: id,
  targetLabel: `Invoice ${number}`,
  changes: diffFields(before, after, ['status', 'dueDate']),
});
```

- Pass the field names to `diffFields()` explicitly (an allowlist). Never pass a whole record. Names that look like secrets keep no values.
- Add the action's plain label and the resource's plain name in `src/audit/audit-labels.ts`, and, to have the entry in the readable trail and the 365-day retention, give the action one of the prefixes listed above, or add a prefix to `TRAIL_ACTION_PREFIXES` in `src/audit/audit-classes.ts`.
- Record inside the same transaction as the change, so an entry exists only if the change happened.

## Security properties

- The trail is append-only: the API exposes only `GET` on `audit-trail` and `audit-logs`, and no service updates or deletes rows except the retention purge.
- Secrets and tokens never reach before and after values (pattern above, enforced in `audit-changes.ts`).
- Retention is validated by the API (0 or 90 to 3650), not only by the form, and changing it needs `settings:update` plus step-up, and is audited.
