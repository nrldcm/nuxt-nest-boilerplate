# Database: replicas, indexes and performance

The API runs on PostgreSQL, MySQL and SQL Server with one TypeORM data source. This page covers read replicas, the index catalogue, pagination, pool sizing and the results of the performance review.

## Read replicas

Replication is off by default. With `DB_READ_REPLICAS` empty the data source is built exactly as before.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `DB_READ_REPLICAS` | empty | Comma-separated `host:port` list. Hostnames, IPv4 and bracketed IPv6 (`[::1]:5432`) are accepted; anything else, duplicates and ports outside 1-65535 fail startup. |
| `DB_REPLICA_USERNAME` | `DB_USERNAME` | Replica login. Give it read-only rights. |
| `DB_REPLICA_PASSWORD` | `DB_PASSWORD` | Replica password. In production a placeholder (`change-me`, `replace-me`, `not-for-production`, `password...`, `secret...`) is refused, like the other secrets. |
| `DB_REPLICA_POOL_SIZE` | `DB_POOL_SIZE` | Connections per replica (PostgreSQL and MySQL; SQL Server always uses `DB_POOL_SIZE`). |

Everything else (`DB_SSL`, timeouts, `statement_timeout`, `appName`, `extra`) is shared by the primary and the replicas. The database name is the same on every node. Migrations, `db:create`, the seed and `migration:generate` ignore the replicas and always use the primary.

### How routing works

TypeORM's `replication: { master, slaves, defaultMode: 'master' }` is used on all three dialects. `defaultMode` is `master`, so every query that does not opt in goes to the primary. That includes every repository call, query builder and `dataSource.query`, and everything inside a transaction.

A read opts in through `ReadReplica` (`src/database/read-replica.ts`, a global provider):

```ts
return this.replica.run(async (manager) => {
  const qb = manager.getRepository(AuditLogEntity).createQueryBuilder('l');
  return qb.orderBy('l.createdAt', 'DESC').getManyAndCount();
});
```

- `run` opens a `slave` query runner, hands you its `EntityManager`, and always releases the runner, also when the work throws.
- Without replicas it runs the work on the primary manager, so callers never branch.
- If the replica fails with a connection-class error (refused, reset, timeout, pool exhausted, login failure, recovery conflict) the work runs again on the primary. Query errors (syntax, constraint, statement timeout) are not retried.
- It logs one warning when the replica goes down and one message when it returns, not one per query. While the replica is down, reads go straight to the primary; one call per five seconds probes the replica again.
- The work function must only read: it can run twice after a failover.
- Do not open a transaction on the manager and do not use it for anything that must see a write made a moment ago.

If a replica is unreachable at startup, the application still boots on the primary alone (`openDataSource` retries without `replication`). It will not pick the replica up until the next restart, so deploy replicas before the API or restart the API after adding one.

### What reads from a replica

| Endpoint | Why it is safe |
| --- | --- |
| `GET /audit-trail` (the audit logs) and `GET /audit-trail/changes` (the readable audit trail) | Append-only history. A few seconds of lag only delays the newest rows. |
| `GET /audit-logs` and `/audit-logs/summary` (the request logs) | Request log, written asynchronously in batches anyway. |
| `GET /users`, `GET /roles`, `GET /policies` (paginated lists) | Administrative lists. |

Everything else stays on the primary: single-record `GET /users/:id`, `/roles/:id`, `/policies/:id` (the UI reads them right after a write), all writes, login, refresh, MFA and OTP, sessions and token revocation, the per-request user loader, the role catalog, the policy store and every access-control decision, seeding and migrations. The access scope for a list (`access.scope`) is computed on the primary before the replica query starts.

### Why master is the default, and lag

A replica is behind by some amount: milliseconds on a healthy PostgreSQL streaming or MySQL GTID replica, much more during a backlog, a long query conflict or a network problem. Anything that reads a replica can return a user that was just suspended, a role whose grants just changed, a token that was just revoked, or an OTP that was just consumed. Those must never be served from a replica, so the default is the primary and each read is opted in on purpose.

After a successful change to users, roles or policies, the instance that made it sends every replica-routed read to the primary for 2 seconds (`ReadReplica.preferPrimary`, triggered by `src/audit/recent-writes.listener.ts`), so a list that reloads right after a save shows the change. This is per instance: with several API instances and no sticky sessions, a reload served by another instance can still lag by the replication delay.

When adding a read, ask whether the user would be confused or a security decision wrong if the data were a minute old. If yes, leave it on the primary.

### Health

`GET /api/health/ready` adds `database_replicas` when replicas are configured:

```json
{ "database_replicas": { "status": "up", "replica": "down", "configured": 1 } }
```

`status` is always `up` for this entry: a dead replica does not fail readiness because reads fall back to the primary. `replica` is `up` or `down` (the result of a `SELECT 1` with a 2 second timeout, which also updates the shared state). Error text is not exposed.

### Development replicas

`docker compose --profile replicas up -d` adds:

| Service | Port | Notes |
| --- | --- | --- |
| `postgres-replica` | `127.0.0.1:55441` | Streaming replica. `pg_basebackup -R -X stream` with a physical replication slot (`replica1`), hot standby. |
| `mysql-replica` | `127.0.0.1:33071` | GTID replica (`SOURCE_AUTO_POSITION=1`), `read_only` and `super_read_only`. Seeded from a `mysqldump --set-gtid-purged=ON` by `mysql-replica-init`. |

The `postgres` and `mysql` services gain replication flags (`hba_file` with a `replicator` rule, WAL senders and slots, and `gtid-mode=ON`). They apply when those containers are next recreated; data volumes are kept. The replica passwords in the compose file are development values. Start only what you need, for example `docker compose --profile replicas up -d postgres postgres-replica`.

```
DB_READ_REPLICAS=127.0.0.1:55441      # postgres
DB_READ_REPLICAS=127.0.0.1:33071      # mysql (DB_USERNAME must exist on the replica; the init script creates app with SELECT only)
```

To see which node served a request on PostgreSQL, query `pg_stat_activity` on the replica (`SELECT application_name, state FROM pg_stat_activity WHERE datname = 'app'`) or compare `pg_is_in_recovery()`. The e2e test below asserts it by inspecting which query runner mode is requested.

### Testing replica routing

`npm run test:e2e:replicas` (or `E2E_READ_REPLICAS=self` with any e2e command) runs every suite with `DB_READ_REPLICAS` pointing at the same server as the primary. Behaviour must be identical, and `test/integration/read-replica.e2e-spec.ts` (active only in this mode) asserts which endpoints use a `slave` query runner and that single-record reads, writes and authentication do not. `E2E_READ_REPLICAS=host:port,...` points the suites at real replicas.

### SQL Server

SQL Server has no streaming replica that fits a development container: readable secondaries need an Always On availability group with at least two instances. For reading only, a read-scale group (`CLUSTER_TYPE = NONE`) works without a cluster manager; automatic failover needs Windows Failover Clustering or Pacemaker on Linux. No compose service is provided. In production:

1. Create the availability group with the secondary as readable: `SECONDARY_ROLE (ALLOW_CONNECTIONS = ALL)` (or `READ_ONLY` if clients must declare read intent).
2. Create a read-only login/user on the secondary and set `DB_REPLICA_USERNAME` / `DB_REPLICA_PASSWORD`. The database is read-only there, so a write by mistake fails instead of corrupting anything.
3. Set `DB_READ_REPLICAS=secondary-1.corp.example:1433,secondary-2.corp.example:1433`, or one DNS name or load balancer address that fronts the readable secondaries.

`ApplicationIntent=ReadOnly` read-only routing through the availability group listener is not usable per node: TypeORM builds one `options` object for the whole data source, so `options.readOnlyIntent` would also send primary writes to a secondary. Point `DB_READ_REPLICAS` at the secondaries (or a name that resolves to them) instead of the listener. Use `ALLOW_CONNECTIONS = ALL` for that setup, since intent is not sent. The primary (`DB_HOST`) can still be the listener, which follows failovers.

Azure SQL (Business Critical, Hyperscale) and Azure SQL Managed Instance expose a read replica through the same `ApplicationIntent=ReadOnly` mechanism on the primary endpoint; the same limitation applies, so use the dedicated read-only replica endpoint where the service provides one.

### Where else to use it

Reads that are heavy and tolerate staleness: reports, exports, dashboards, search, "recent activity" feeds and list endpoints added later. Wrap the whole read in `ReadReplica.run`, take repositories from the manager it passes, and keep `AccessControlService.scope(...)` (a primary read) outside it.

## Index catalogue

Indexes are declared on the entities and created by the per-dialect migrations in `src/database/migrations/<dialect>`. Generate new ones with `npm run migration:generate -- <Name>` (it needs all three databases; set `DB_NAME` to a scratch name so a running e2e suite is not disturbed).

| Table | Index | Columns | Serves |
| --- | --- | --- | --- |
| `users` | `uq_users_email` | `email` (unique) | Login and uniqueness. Emails are lower-cased by the schemas; MySQL and SQL Server collations are case-insensitive anyway. |
| `users` | `uq_users_phone` | `phone` (unique, `WHERE phone IS NOT NULL` on PostgreSQL and SQL Server) | Phone login and uniqueness. |
| `users` | `ix_users_created_at`, `ix_users_last_name` | one column | List sorted by `createdAt` / `lastName`. |
| `users` | `ix_users_status_created`, `ix_users_department_created` | `(status \| department, created_at)` | Filtered lists, and the ABAC scope on `status` / `department`. |
| `users` | `ix_users_created_by_created` | `(created_by_id, created_at)` | The ABAC scope "users I created" (`resource.createdById`). Added by `QueryIndexes`. |
| `user_roles` | primary key, plus one index per column | `(user_id, role_id)`, `user_id`, `role_id` | Per-request role lookup and role usage counts. |
| `roles`, `permissions`, `policies` | `uq_*_name` / `uq_permissions_code` | unique name or code | Lookups and uniqueness. |
| `role_permissions` | `uq_role_permissions_role_permission` | `(role_id, permission_id)` unique | Grants of a role. |
| `role_permissions` | `ix_role_permissions_permission_id` | `permission_id` | Reverse lookup, and cascading deletes from `permissions` (PostgreSQL and SQL Server do not index foreign keys; MySQL does, so the index is not created there). Added by `QueryIndexes`. |
| `audit_logs` | `ix_audit_logs_created_id` | `(created_at, id)` | Newest-first list: the order `created_at DESC, id DESC` is read straight from the index, and the retention purge. Replaces `ix_audit_logs_created_at`. |
| `audit_logs` | `ix_audit_logs_user_created`, `_status_created`, `_route_created`, `_ip_created` | `(column, created_at)` | The equality filters with a time sort. |
| `audit_logs` | `ix_audit_logs_request_id` | `request_id` | Joining a request to its trail rows. |
| `audit_trail` | `ix_audit_trail_created_id` | `(created_at, id)` | Newest-first list. Replaces `ix_audit_trail_created_at`. |
| `audit_trail` | `ix_audit_trail_actor_created`, `_action_created`, `ix_audit_trail_resource` | `(actor_id \| action \| resource_type, resource_id, created_at)` | Filters. |
| `audit_trail` | `ix_audit_trail_request_id` | `request_id` | Joins with the request log. |
| `refresh_tokens` | `ix_refresh_tokens_family_id`, `_user_id`, `_family_expires_at` | one column | Rotation, per-user revocation, the sweep. |
| `refresh_token_revocations`, `mfa_*`, `otp_challenges`, `*_tokens`, `user_devices`, `user_notifications`, ... | see the entities | | Token and OTP lookups by hash (unique), by user, and by expiry for sweeps. |

Not indexed on purpose:

- `users` search (`LOWER(email) LIKE '%term%'`): a leading wildcard cannot use a B-tree. On PostgreSQL a `pg_trgm` GIN index on `lower(email)`, `lower(first_name)`, `lower(last_name)` fixes it; it needs the extension and an expression index, so it is left to deployments that need it.
- `audit_logs.path` prefix filter and `method`, `duration_ms`: the time-ordered index plus the filter is fast for the usual recent windows. A `path` index does not fit MySQL (utf8mb4 `varchar(1000)` exceeds the 3072-byte key limit).
- Covering indexes (`INCLUDE`) cannot be expressed on the entities, so `migration:generate` would try to drop them.

## Pagination

- Lists use `page` / `limit` (max 100) with a total, computed with `LIMIT/OFFSET` plus `COUNT(*)`. This is exact and simple, and fine for tables up to hundreds of thousands of rows.
- The two growing tables (`audit_logs`, `audit_trail`) are ordered by `(created_at, id)` which the index serves, so the first pages are instant. Deep pages and `COUNT(*)` still scale with the table (see numbers below). If these tables get big, narrow the window with `from` / `to` (indexed), keep retention short (Settings, Data retention, or `AUDIT_LOG_RETENTION_DAYS` and `AUDIT_TRAIL_RETENTION_DAYS`; at least 90 days unless 0), or add a keyset cursor on `(created_at, id)`: `WHERE created_at < :c OR (created_at = :c AND id < :id)` is portable across the three databases and uses the same index.
- The notification inbox (`src/notifications/cursor.ts`) already uses a cursor.
- There is no export endpoint for the audit tables. A future export must stream in batches (keyset on `(created_at, id)`), not load the table.

## Pool sizing and timeouts

| | PostgreSQL | MySQL | SQL Server |
| --- | --- | --- | --- |
| Pool size | `max = DB_POOL_SIZE` | `connectionLimit = DB_POOL_SIZE` | `pool.max = DB_POOL_SIZE` |
| Wait for a free connection | `connectionTimeoutMillis` 10 s | no limit (mysql2 has no acquire timeout) | `acquireTimeoutMillis` 10 s |
| Connect | 10 s | `connectTimeout` 10 s | `connectionTimeout` 10 s |
| Statement limit | `statement_timeout` 30 s, `idle_in_transaction_session_timeout` 60 s | none from the client; set `max_execution_time=30000` (reads only) on the server | `requestTimeout` 30 s |
| Idle connections | closed after 30 s | closed after 30 s, `maxIdle = DB_POOL_SIZE` | closed after 30 s |
| Keep-alive | on | on | n/a |

Every query slower than 2 seconds is logged by TypeORM (`maxQueryExecutionTime`). Parameters are always bound (`pg` extended protocol, `mysql2` client-side escaping, `tedious` RPC parameters), never concatenated.

Sizing: the total the database sees is `instances x (DB_POOL_SIZE + DB_REPLICA_POOL_SIZE per replica pool)`, and it must stay under the server's connection limit (`max_connections` is 100 by default on PostgreSQL) with room for migrations, admin tools and other services. A Node process runs queries concurrently on few connections: start with 10, raise it only when the pool is observably saturated (requests wait for a connection), and prefer more instances with small pools or PgBouncer / ProxySQL in front over a large pool. The audit log writer uses one connection per second at most. A replica pool can be smaller than the primary's (`DB_REPLICA_POOL_SIZE`), since only list endpoints use it. `DB_REPLICA_POOL_SIZE` is applied per replica node on MySQL, and to the replica pools right after connecting on PostgreSQL. SQL Server pools share one `pool` setting in TypeORM, so there replicas always use `DB_POOL_SIZE`.

## Request-log write path

`RequestAuditService` already keeps requests off the critical path: each request pushes one row into an in-memory buffer when the response finishes, a timer flushes up to 50 rows per `INSERT` every second, the buffer is capped at 10 000 rows (extra rows are dropped and counted in `audit_log_dropped_total`), and a failed flush is logged and dropped rather than retried. A slow or unavailable database therefore costs memory (bounded), never latency or availability. `AuditService.record` (the trail) is awaited, but only for security and administrative events, and inside the same transaction as the change it describes when one exists.

The hourly retention purge (see [audit.md](audit.md)) deletes expired rows in batches of 1 000 ids (at most 100 batches per run), so a large backlog does not hold a long lock, bloat the write-ahead log or escalate to a table lock on SQL Server.

## Performance findings

Measured on PostgreSQL 18 (local container), 200 000 `audit_logs`, 100 000 `audit_trail`, 50 000 `users`, `EXPLAIN (ANALYZE)`, median of 6 runs. The script is not part of the repository.

| Query | Before | After | Change |
| --- | --- | --- | --- |
| `audit_logs` first page, `ORDER BY created_at DESC, id DESC LIMIT 20` | 0.21 ms (Index Scan + Incremental Sort) | 0.12 ms (Index Scan only) | `ix_audit_logs_created_id` |
| `audit_logs` page at offset 100 000 | 93 ms | 41 ms | same index, no sort |
| `audit_logs` filtered by route, newest first | 0.26 ms | 0.17 ms | same index |
| `audit_trail` first page | 0.16 ms | 0.06 ms | `ix_audit_trail_created_id` |
| `audit_trail` by action | 0.21 ms | 0.08 ms | same index |
| Retention batch select (`created_at < cutoff LIMIT 1000`) | 0.84 ms (Seq Scan) | 0.50 ms (Index Only Scan) | same index |
| `GET /audit-logs/summary`, 7 days: 4 queries to 2 | 725 ms | 317 ms | totals, status and method counts merged into one `GROUP BY method, status_code`; the average is computed from sums |
| Users visible to a "created by me" scope | 6.2 ms (Seq Scan) | 0.14 ms | `ix_users_created_by_created` |

The summary comparison was repeated on a warm cache with the same data (435 ms before, 237 ms after). Absolute figures vary with the machine; the ratios are what to read.

Unchanged and worth knowing:

- `COUNT(*)` over 200 000 `audit_logs` takes 34-94 ms and grows linearly; it runs for every page of `GET /audit-logs` and `GET /audit-trail`. Use `from` / `to`, short retention, or a keyset cursor for very large tables.
- Users search with a leading wildcard scans the table (76-83 ms at 50 000 users); see the index notes.
- No N+1 queries were found. `GET /users` runs the page query plus one `IN (...)` query for the roles of that page. `GET /roles` runs an id query plus one query with the grants. The per-request user loader is one indexed query, and role grants come from the cached role catalog.
- `revokeUserRefreshTokens` inserts one revocation per refresh-token family in a loop; a user has a handful of families, so it was left alone.
- MySQL has no client-side statement timeout; set `max_execution_time` on the server (the compose file does not, to leave the existing container alone).
