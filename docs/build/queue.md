# Message queue

Emails and text messages go through a Redis queue, so a request never waits for an email or text provider. It is optional: with `REDIS_URL` empty everything works as before, and the API does not need anything else set up.

## What it does

1. The API writes the message to the `notification_outbox` table. That row is the record and stays the source of truth.
2. It adds a job with the row id to Redis and answers. This holds for one-time codes too. A refusal that is known at once (the feature is off, the country is not allowed, a limit) still answers at once.
3. A worker takes the job, claims the row with a conditional update, sends it, and records the result in the row. The job is then removed from Redis, also when it failed for good.
4. A provider error that can be retried gets a new job with the delay of today (30 s, doubling, at most 1 hour) up to `NOTIFICATIONS_MAX_ATTEMPTS`. A code is never retried.

Order of work: codes and reset links first, then security alerts, then everything else, so a notice to thousands of people never delays a sign-in code. Emails and texts have separate queues, each with its own rate (`NOTIFICATIONS_EMAIL_PER_SECOND`, `NOTIFICATIONS_SMS_PER_SECOND`) and `NOTIFICATIONS_CONCURRENCY` jobs at a time. A broadcast adds its jobs in bulk.

A code that is still not delivered 5 minutes after it was made is never sent: the person has to ask for a new one. The sign-in screen already offers "Resend code" and other ways, and says "We are sending", not "We sent".

What is in Redis: the row id, when the job is due, its rank, and the message content encrypted with AES-256-GCM (key derived from `OTP_PEPPER`, bound to the row id). Codes, links and addresses cannot be read there. Nothing of the message goes to the logs or into the queue's error text.

## Nothing to set up

`node scripts/setup.mjs` starts a Redis container (`api-boilerplate-redis`, port 56379 on this computer only) and puts `REDIS_URL` in a new `.env`. `--no-redis` leaves it out. An existing `.env` is not changed: add `REDIS_URL=redis://:redis_dev_password@127.0.0.1:56379` yourself. `npm run dev:inbox` works as before.

## See the state

- `GET /api/health/ready` shows `notification_queue` with `queue` `up` or `down`, whether this process runs a worker, and the jobs waiting and active. It never fails readiness.
- `GET /metrics` has `notification_queue_jobs{state="waiting|active|delayed|failed"}` and `notification_queue_oldest_waiting_seconds` (the age of the oldest message not yet delivered, from the table).
- The `notification_outbox` table shows every message and its status; `GET /api/v1/dev/outbox` shows it in development.

## When Redis is down

Sending still works: the row is written, the request succeeds, and the log says once "Redis does not answer". The retry loop (`NOTIFICATIONS_RETRY_INTERVAL_MS`) sends the pending rows from this process. When Redis returns, new messages use the queue again.

Honest limits:

- While Redis is down the content of a message exists only in this API's memory (the last 5000 messages). If the API restarts in that time, those rows fail with `content_not_retained`, as they did before the queue. They are never lost silently.
- Messages that were already in Redis when it stopped wait for it: their row says `waiting_in_queue` in `last_error`, and they are sent when Redis is back. A code expires after 5 minutes. After 24 hours without Redis the rest fails with `content_not_retained`.
- If Redis really loses a job (it was wiped, or the last second of writes was lost in a crash), the retry loop notices it: after 1 minute for codes, 10 minutes for the rest. The content is gone then, so the row fails with `content_not_retained`. You can see it in the table; it is never lost silently.
- A message is sent twice only if the process stops after the provider answered and before the row was updated, and the 1-minute lease then runs out. Not sending it at all would be worse. A provider that accepts an `id` can drop the duplicate; none of the built-in ones does.

Two API instances, a restart, or Redis returning cannot send a message twice by themselves: the row is claimed with one conditional update, and a job for a row that is already sent or failed does nothing.

## Run the worker on its own

By default every API process also works the queue. To separate them, start the API with `NOTIFICATIONS_WORKER=false` and run, with the same `.env`:

```bash
cd api-boilerplate
npm run build
npm run start:worker
```

The worker has no web server and no scheduled-activity runner. On SIGTERM it stops taking jobs and waits for the running ones, at most `SYSTEM_DRAIN_TIMEOUT_MS`. A job that was running when a process died goes to another worker and is sent after about a minute. If no worker runs anywhere, messages wait in Redis until one does: check `worker` in `GET /api/health/ready` and the age metric.

## Settings

| Setting | Meaning |
| --- | --- |
| `REDIS_URL` | `redis://` or `rediss://` address. Empty means no queue. Secret. |
| `REDIS_KEY_PREFIX` | Start of every key (default `boilerplate`), so apps can share a Redis. |
| `REDIS_ALLOW_INSECURE` | Production only: accept a Redis on another machine without a password or TLS. |
| `NOTIFICATIONS_WORKER` | `true` (default) or `false`: this process sends queued messages. |
| `NOTIFICATIONS_CONCURRENCY` | Jobs at a time per channel (default 5). |
| `NOTIFICATIONS_EMAIL_PER_SECOND` / `NOTIFICATIONS_SMS_PER_SECOND` | Most jobs started per second per channel (defaults 10 and 5). Keep them under your provider's limit. |

The queue uses the `bullmq` and `ioredis` packages, which `npm install` brings in. If `ioredis` is missing, the API logs an error and sends without the queue.

## Going live with Redis

- Use a Redis with a password or TLS. In production the API refuses a Redis on another machine without either, unless `REDIS_ALLOW_INSECURE=true` (a closed private network), and refuses the development password. A Redis on the same machine is accepted as it is.
- Set `maxmemory-policy noeviction` and turn on append-only persistence (`appendonly yes`), as `docker-compose.yml` does. With `noeviction` a full Redis refuses new jobs, which then wait in the table, instead of dropping queued ones.
- Alert on `notification_queue_oldest_waiting_seconds`.
- A managed Redis that only works in cluster mode is not covered here.
