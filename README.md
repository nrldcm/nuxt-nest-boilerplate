# nuxt-nest-boilerplate

A security-first starter for a backend (NestJS) and a dashboard (Nuxt) that already have users, roles, access control, sign-in, audit and notifications. You add your own features on top.

## Start in three commands

You need Node 26 or newer and Docker (it runs the database).

```bash
git clone <your repository address> boilerplate
cd boilerplate
node scripts/setup.mjs
node scripts/dev.mjs
```

Then open <http://localhost:3001/login>. Sign in with `admin@example.com` and the password that `setup.mjs` printed (it is also `SEED_ADMIN_PASSWORD` in `api-boilerplate/.env`). The API is at <http://localhost:3000> and its docs at <http://localhost:3000/docs>.

`setup.mjs` is safe to run again. `node scripts/setup.mjs --check` only reports what is missing. Press Ctrl+C to stop both servers. Problems? See [Set up](docs/build/set-up.md#problems-and-fixes).

## What is included

- **Users and access:** users, roles, permissions, and allow or deny policies. Rules are built by choosing from lists, and what you add in code appears in those lists by itself.
- **Sign-in:** password, passkeys, Google and Facebook, self sign-up with approval, forgot password, account recovery.
- **Verification:** a second step by text, email, authenticator app, in-app authenticator, backup code or passkey, or by approving on another device.
- **Audit:** an audit trail in plain words, audit logs, request logs, and retention settings.
- **Notifications:** a bell in the app, email and text, one email design with your name and color. Emails and texts go through a Redis queue, so a request never waits for a provider; without Redis they are still sent.
- **Log files:** one set per day, split into parts, with secrets removed and old files deleted.
- **Operations:** feature switches, maintenance mode, and, for the developer role only, planned activities and an optional System console.
- **Single sign-on** for your other apps, with "confirm it is you" and messages from apps.
- **Protection between the web server and the API:** signed requests and encrypted answers.
- **Three databases:** PostgreSQL (default), MySQL and SQL Server.

## What next?

| I want to... | Read |
| --- | --- |
| Understand the setup, change ports, fix a problem | [Set up](docs/build/set-up.md) |
| Use MySQL or SQL Server, or a read replica | [Choose your database](docs/build/choose-your-database.md) |
| Know where things are and the rules of the code | [How it works](docs/build/how-it-works.md) |
| Add my first feature, step by step | [Your first feature](docs/build/your-first-feature.md) |
| Connect an app I already have | [Connect your app](docs/build/connect-your-app.md) |
| Send emails and texts through a queue | [Message queue](docs/build/queue.md) |
| Find out what a server did | [Log files](docs/build/logs.md) |
| Put this API in front of my microservices | [Use it as a gateway](docs/build/api-gateway.md) |
| Sign in with Google or Facebook | [Google and Facebook](docs/build/google-and-facebook.md) |
| Go to production | [Go live](docs/build/go-live.md) |

Using an AI assistant? It reads [`AGENTS.md`](AGENTS.md).

## Everyday commands

| Where | Command | Does |
| --- | --- | --- |
| root | `node scripts/dev.mjs` | Starts the API and the web app together. |
| root | `node scripts/setup.mjs --check` | Reports what is ready. |
| root | `node --test scripts/test/` | Tests of the two scripts. |
| root | `node scripts/check-docs.mjs` | Checks that the documentation points to real files and names. |
| root | `node scripts/env-organize.mjs` | Puts every `.env` in the same grouped order. Add `--check` to only report. |
| root | `node scripts/release.mjs minor --dry-run` | Shows what a release would do. It does not commit. |
| `api-boilerplate` | `npm test`, `npm run lint`, `npm run typecheck` | Unit tests (no database), lint, type check. |
| `api-boilerplate` | `npm run dev:inbox` | Shows the codes and links the API would email or text. |
| `web-boilerplate` | `npm test`, `npm run lint`, `npm run typecheck` | The same for the web app. |

## Folders

| Folder | What it is |
| --- | --- |
| [`api-boilerplate/`](api-boilerplate) | The NestJS 12 API. [Its README](api-boilerplate/README.md). |
| [`web-boilerplate/`](web-boilerplate) | The Nuxt 4 dashboard. [Its README](web-boilerplate/README.md). |
| [`examples/sso-sample-app/`](examples/sso-sample-app) | A small app that signs in through single sign-on. |
| [`scripts/`](scripts) | Setup, dev, release and documentation tools. |
| [`docs/`](docs) | The documentation, by reader. |

## Documentation

- [`docs/README.md`](docs/README.md): the index, by who you are.
- [`docs/guide/`](docs/guide): plain-language guides for people who use and manage the app.
- [`docs/build/`](docs/build): pages for developers.
- [`api-boilerplate/docs/`](api-boilerplate/docs): the deep references (sign-in, audit, single sign-on, databases, request signing, response encryption).

## Versions

[`CHANGELOG.md`](CHANGELOG.md) lists what changed. The API and the web app share one version number. The dashboard's "What's new" page reads `web-boilerplate/app/data/whats-new.ts`: add a release there when you cut a version.
