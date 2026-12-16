# Log files

One job: find out what the API and the web server did, from files on disk.

Both servers write what they log to files, one JSON object per line. The files rotate by day and by size, so none gets big enough to lag when you open it. Old files delete themselves. The code is `api-boilerplate/src/common/rotating-log-writer.ts` (the web copy is `web-boilerplate/server/utils/rotating-log-writer.ts`).

## Where the files are

| Server | Folder | Files |
| --- | --- | --- |
| API | `api-boilerplate/logs/` | `api-DATE.N.log`, `api-error-DATE.N.log`, `api-http-DATE.N.log` |
| Notification worker (`npm run start:worker`, see [Message queue](queue.md)) | `api-boilerplate/logs/` | `worker-DATE.N.log`, `worker-error-DATE.N.log` |
| Web server | `web-boilerplate/logs/` (the folder you start it from) | `web-DATE.N.log`, `web-error-DATE.N.log` |

- `DATE` is the day, like `2026-12-16`. `N` is the part of that day: `1`, `2`, `3`, and so on.
- `api-DATE.N.log` has everything the API logs, except the request lines. `api-error-...` has only warnings, errors and crashes, so problems are quick to find. `api-http-...` has one line per HTTP request.
- The web server writes only its own errors and warnings (`web-...` and `web-error-...`). It prints nothing new to its console and sends nothing to the browser.
- The folders are ignored by git.

A new file starts at midnight in the time zone of `SCHEDULE_DEFAULT_TIMEZONE` (default `Asia/Manila`). The web server has its own setting for it, `NUXT_LOG_TIME_ZONE` (same default). A new part starts when a file reaches `LOG_FILE_MAX_MB` (default 10). After a restart, the server continues the last part of the day while it has room. The time inside each line is always UTC (`2026-12-16T00:35:14.840Z`).

## A line

```json
{"time":"2026-12-16T00:35:29.528Z","level":"warn","context":"HTTP","requestId":"8469de5c-6302-48e9-aae9-0e3eabcdc16d","message":"POST /api/v1/auth/login 401 100ms","event":"http_request","method":"POST","path":"/api/v1/auth/login","statusCode":401,"durationMs":100}
```

Every line has `time`, `level` (`info`, `warn`, `error`, `fatal`, `debug`), `context`, `message` and, when there is one, `requestId` (the same id as the `X-Request-Id` header and the audit trail) and `stack`. Other values come after them.

## Read and search

PowerShell, in `api-boilerplate`:

```powershell
# The last 50 lines of today's first part
Get-Content logs\api-2026-12-16.1.log -Tail 50
# Follow it live
Get-Content logs\api-2026-12-16.1.log -Wait -Tail 20
# Everything about one request, in every file
Select-String -Path logs\*.log -Pattern '8469de5c-6302-48e9-aae9-0e3eabcdc16d'
# Errors as a table
Get-Content logs\api-error-*.log | ForEach-Object { $_ | ConvertFrom-Json } | Select-Object time, level, context, message | Format-Table -AutoSize
# Requests slower than one second
Get-Content logs\api-http-*.log | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object durationMs -gt 1000 | Select-Object time, method, path, statusCode, durationMs
```

bash, in `api-boilerplate`:

```bash
tail -n 50 logs/api-2026-12-16.1.log
tail -f logs/api-2026-12-16.1.log
grep -h '8469de5c-6302-48e9-aae9-0e3eabcdc16d' logs/*.log
# With jq: errors as a table, and slow or failed requests
cat logs/api-error-*.log | jq -r '[.time, .level, .context, .message] | @tsv'
cat logs/api-http-*.log | jq -c 'select(.durationMs > 1000 or .statusCode >= 500)'
```

Any editor opens a part quickly, because one part is at most `LOG_FILE_MAX_MB`.

## How long they stay

- Files older than `LOG_FILE_RETENTION_DAYS` (default 14) are deleted. `0` keeps them.
- When all the files together are over `LOG_FILE_MAX_TOTAL_MB` (default 500), the oldest are deleted first, until the total fits. `0` means no cap. The file being written, and any file changed in the last minute, are never deleted.
- The server only deletes files of its own folder whose name is exactly this pattern: `<app>[-error|-http]-YYYY-MM-DD.N[.pPID].log`. Any other file is left alone, so do not put the logs in a folder with other things you want to keep, and never point `LOG_DIR` at a folder you use for something else.
- These are not the audit records. The audit trail and the request log table keep their own retention (Settings).

## What is never in them

- Passwords, tokens (access, refresh, bearer, JWT), one-time codes, cookies, `Authorization` and other secret headers, request and response bodies, and the values of secret environment variables. The writer replaces them with `[REDACTED]`, by the name of the key (`password`, `token`, `secret`, `cookie`, `code`, `otp`, `body`, `headers` and similar) and by what the text looks like (`Bearer ...`, JWTs, `code is 123456`, `token=...`, a password inside a URL).
- A request line has the method, path (no query string), status, time, address, user id, browser name and a cleaned query. It has no headers and no body.
- A value with a line break stays on one line, because every entry is one JSON object: the break is written as `\n`.
- On macOS and Linux, files are created readable by the owner only (`0600`, folder `0700`). Windows does not support this: use the folder's permissions.

The redaction is a safety net, not a licence: do not log secrets on purpose. The rules are in `log-redaction.ts` and its tests.

## Change it or turn it off

API (`api-boilerplate/.env`):

| Setting | Default | Meaning |
| --- | --- | --- |
| `LOG_FILE_ENABLED` | `true` (`false` when `NODE_ENV=test`) | Writes the files. `false` turns it off. |
| `LOG_DIR` | `logs` | Folder. A relative path starts in the API project folder. |
| `LOG_FILE_MAX_MB` | `10` | Size of one part. |
| `LOG_FILE_RETENTION_DAYS` | `14` | Days kept. |
| `LOG_FILE_MAX_TOTAL_MB` | `500` | Cap on all files. |

Web server: the same, named `NUXT_LOG_FILE_ENABLED`, `NUXT_LOG_DIR` (relative to where you start it), `NUXT_LOG_FILE_MAX_MB`, `NUXT_LOG_FILE_RETENTION_DAYS`, `NUXT_LOG_FILE_MAX_TOTAL_MB` and `NUXT_LOG_TIME_ZONE`. They are read at start: restart to apply a change.

Console output is unchanged. `AUDIT_LOG_STDOUT` still decides whether request lines are printed; the `api-http-` file gets them either way.

## If the disk fails

The server keeps running. It prints one warning on the console, keeps up to 4 MB of lines per file kind in memory, and tries again every 30 seconds. If the memory fills, the oldest lines are dropped and a line in the file (and a console warning) says how many. Nothing waits for the disk: a request never slows down because of the logs. On a normal stop the last lines are written within two seconds.

## Several servers

- **Several processes on one machine, same folder.** The first one owns the plain names. A second one, while the first is alive, adds its process id: `api-2026-12-16.2.p4321.log`, so two processes never write the same file and lines never mix. A file named with a process id is a new file after each restart. Better: give each process its own `LOG_DIR`.
- **Docker.** The folder inside a container disappears with it. Either mount a volume on the folder (one volume per container) and keep `LOG_DIR` as it is, or set `LOG_FILE_ENABLED=false` and collect the console output (`LOG_JSON=true`, the production default) with `docker logs` or your log tool. Do not share one mounted folder between containers: each sees itself as process 1, and they would write the same files.
- **Many machines.** Ship the files or the console output to a central tool (Loki, ELK). The files are one JSON object per line, so most shippers read them as they are.

## Try it

```bash
cd api-boilerplate
LOG_FILE_MAX_MB=0.05 npm run start:dev
```

In PowerShell, set `$env:LOG_FILE_MAX_MB='0.05'` first. Open a few pages and watch `logs/` grow new parts every 50 KB.
