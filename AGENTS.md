# Instructions for AI coding assistants

**What this file is:** the guide an AI assistant (Claude Code, Cursor, Copilot, Codex and others) reads before it changes this project, so it builds on what is here and does not break it. It is plain documentation, so people can read it too. If you are a person looking for how to start, open [`README.md`](README.md).

`node scripts/check-docs.mjs` checks that every file, command and name mentioned here really exists. Run it after you change this file.

## What this project is

A security-first starter. It already has users, roles, access policies, sign-in, two-step verification, audit, notifications, settings, system tools and single sign-on. Teams add their own features beside it.

| Folder | What it is |
| --- | --- |
| `api-boilerplate/` | NestJS 12 API, TypeScript, ES modules, TypeORM, on PostgreSQL, MySQL or SQL Server |
| `web-boilerplate/` | Nuxt 4 dashboard with Nuxt UI. Its server is the only thing the browser talks to |
| `examples/sso-sample-app/` | A separate app that signs in through this one. An example, not part of the core |
| `scripts/` | Tools for the whole repository: `node scripts/setup.mjs` sets it up, `node scripts/dev.mjs` runs it |
| `docs/` | Guides for people: `docs/guide/` in plain language, `docs/build/` for developers |

Node 26 is required (`api-boilerplate/.nvmrc`).

## How a request travels

```
Browser -> POST /_rpc (encrypted) -> web-boilerplate/server -> /api/v1/... (Bearer token) -> api-boilerplate -> database
```

1. A page calls an operation by name with `useRpc()` or `useRpcData()`.
2. `web-boilerplate/server/rpc/registry.ts` turns that operation into one API call.
3. The API checks the permission, does the work, writes the audit entry and answers.

The browser never gets an access token and never calls the API.

## How to work here

1. **Read before you write.** Open the nearest existing feature and copy its shape. Good examples: `api-boilerplate/src/roles/` for an API module, `web-boilerplate/app/pages/roles/` for pages.
2. **Do not guess.** If you are not sure that a function, setting, route or command exists, search for it. If it is not in the code, it does not exist. Say so instead of inventing it.
3. **Add beside the core, not inside it.** A new feature gets its own module and pages. Change a core module only when the task is about that module.
4. **Keep the flows below as they are** unless the person asked for that exact change. If a task seems to need it, stop and ask.
5. **Prove it.** Run the checks at the end of this file and report what you saw. Never say that a test passed if you did not run it.

### Flows you must not change without being asked

| Flow | Where it lives |
| --- | --- |
| Sign-in and the second step | `api-boilerplate/src/auth/login-pipeline.service.ts`, `api-boilerplate/src/auth/mfa-challenge.service.ts` |
| "Confirm it is you" for sensitive actions | `api-boilerplate/src/auth/step-up.ts` |
| Account lock and limits on codes | `api-boilerplate/src/auth/lockout.service.ts`, `api-boilerplate/src/auth/otp.service.ts` |
| Sessions and refresh tokens | `api-boilerplate/src/auth/sessions/`, `web-boilerplate/server/utils/token-refresher.ts` |
| Access decisions, and the rule that only the `developer` role opens the system tools (`*` does not cover `system:*`) | `api-boilerplate/src/access-control/` |
| Encrypted transport and signed requests | `web-boilerplate/server/rpc/`, `web-boilerplate/server/utils/signing.ts`, `api-boilerplate/src/common/crypto/` |
| Delivery of emails and texts: the row in `notification_outbox` is the record, the queue only hands over | `api-boilerplate/src/notifications/notifications.service.ts`, `api-boilerplate/src/notifications/queue/` |
| Audit recording and retention | `api-boilerplate/src/audit/` |
| Single sign-on protocol | `api-boilerplate/src/sso/` |

Never weaken a security check to make a test or a feature pass.

## Rules for the API

- **Every route declares who may use it:** `@RequirePermission('things:read')`, `@Authenticated()` (both in `api-boilerplate/src/access-control/access.policy.ts`) or `@Public()`. A route without one is refused.
- **Permissions** are listed in `api-boilerplate/src/access-control/permissions.ts`. A new kind of thing also needs an entry at the end of `RESOURCE_ATTRIBUTES` in `api-boilerplate/src/access-control/attributes.ts`, and its name in the list in `api-boilerplate/src/policies/policies.service.spec.ts`. Give each attribute a `label` for people who are not developers. The web app reads both files through the API: never list permissions or attributes there. Built-in roles get theirs in `api-boilerplate/src/database/seed.ts`.
- **Validate input with zod schemas** (`@Body({ schema })`) in a `*.schemas.ts` file, and describe responses with `@ApiOkResponse({ standardSchema })`.
- **Audit every change:** call `audit.record({ ... })` inside the same transaction, with `changes: diffFields(before, after)` and a `targetLabel`. For the entry to show in the Audit trail, its action must start with a prefix in `TRAIL_ACTION_PREFIXES` (`api-boilerplate/src/audit/audit-classes.ts`). Plain words for the action go in `ACTION_WORDS` (`api-boilerplate/src/audit/audit-trail-view.ts`), and field names in `api-boilerplate/src/audit/audit-labels.ts`. Never record passwords, tokens or codes.
- **Send emails and texts** with `NotificationsService.send()` (or `sendMany()` for many), with a template in `api-boilerplate/src/notifications/templates.ts`. It stores the message and returns at once. Never call a provider yourself, and never wait for delivery in a request.
- **Log** with the Nest `Logger`. It also goes to the log files. Never log passwords, tokens, codes or request bodies: the removal of secrets in `api-boilerplate/src/common/log-redaction.ts` is a safety net, not a permission.
- **Three databases, one behaviour.** Use the column helpers in `api-boilerplate/src/database/columns.ts` and portable SQL. To compare a date with `=` in a query, pass it through `exactDate()` (SQL Server rounds it otherwise). Add entities to `ENTITIES` in `api-boilerplate/src/database/typeorm-options.ts`.
- **Migrations exist for all three databases.** Create them with `npm run migration:generate -- AddThings` (it needs the three containers running). Never edit a migration that was already released.
- **Sensitive actions** get `@RequireStepUp('sensitive')` and an entry in `api-boilerplate/src/auth/step-up-actions.ts`. The same list exists in `web-boilerplate/shared/types/step-up-actions.ts`; a test keeps both in step.
- **A new setting** goes in the schema in `api-boilerplate/src/config/`, in `api-boilerplate/.env.example`, in `api-boilerplate/src/system/config-registry.ts` (a test fails otherwise) and in a section of `scripts/env-organize.mjs`.
- **Imports are ES modules:** relative imports end in `.js`. Tests use Vitest (`vi.fn()`).
- For NestJS itself, read `api-boilerplate/AGENTS.md`: this version is newer than most training data.

## Rules for the web app

- **One operation, four places:** the input in `opSchemas`, the result in `OpOutputs` and the access rule in `opAccess` (all in `web-boilerplate/shared/rpc/contract.ts`), and the handler in `web-boilerplate/server/rpc/registry.ts`. `opAccess` is `'public'`, `'session'` or a permission.
- **Pages** start with `definePageMeta({ permission: 'things:read' })`, use `PageShell` for the frame and `DataRegion` for loading, empty and error states. The menu is in `web-boilerplate/app/layouts/default.vue`.
- **Messages:** use `useNotify()` and `describeError()`. Never show raw server errors.
- **Never** call the API from the browser, put a token or secret in client code, or print to the browser console.
- **Use Nuxt UI components** and the theme colors. Icons are Lucide (`i-lucide-...`).
- **Words on the screen:** short, plain English, sentence case.
- **A new operation** needs a sample input in `samples` in `web-boilerplate/tests/unit/registry.test.ts`.
- After an API route changes, refresh the types with `npm run api:types` in `web-boilerplate` while the API runs with `SYSTEM_CONSOLE_ENABLED=true`. Without it the System console routes are missing from the result and tests fail.

## Steps to add a feature

A complete, tested example with all the code is in [`docs/build/your-first-feature.md`](docs/build/your-first-feature.md). Follow it. In short, for "Things" that people can list and edit, in this order:

1. API: entity and migration, then permission, schemas, service with audit, controller, module in `api-boilerplate/src/app.module.ts`.
2. API: unit tests beside the code (`*.spec.ts`), an e2e test in `api-boilerplate/test/api/`, and the new routes in the list in `api-boilerplate/test/api/platform.e2e-spec.ts`.
3. Web: run `npm run api:types`, then the operation in the contract and the registry, then the page and the menu entry.
4. Web: tests in `web-boilerplate/tests/unit/` or `web-boilerplate/tests/nuxt/`.
5. One line in `CHANGELOG.md` under Unreleased. If people will notice it, also in `web-boilerplate/app/data/whats-new.ts`.

## Check your work

Run these in the folder you changed. The first three need no database.

| In `api-boilerplate` | In `web-boilerplate` |
| --- | --- |
| `npm run typecheck` | `npm run typecheck` |
| `npm run lint` | `npm run lint` |
| `npm test` | `npm test` |
| `npm run build`, then `npm run test:e2e` (one database) or `npm run test:e2e:all` (all three) | `npm run test:e2e` (needs both apps running) |

E2e tests of the API run against the compiled `dist/`, so build first.

## Do not

- Do not read, print, change or commit `.env` files. Use `.env.example` for new settings.
- Do not add a package when the platform or an installed one can do it. Ask first.
- Do not put business features or samples in the core.
- Do not commit, push, delete data or run a migration on a shared database unless the person asked for it.
- Do not edit generated files by hand: `web-boilerplate/shared/api/schema.d.ts`.

## Where to read more

| Question | File |
| --- | --- |
| Sign-in, verification, devices, sessions, notifications, settings | `api-boilerplate/docs/identity-and-mfa.md` |
| What is recorded and for how long | `api-boilerplate/docs/audit.md` |
| Single sign-on and apps | `api-boilerplate/docs/sso.md` |
| Which database, read replicas, indexes, pools | `docs/build/choose-your-database.md`, `api-boilerplate/docs/database.md` |
| Setting the project up, common problems | `docs/build/set-up.md` |
| The queue for emails and texts | `docs/build/queue.md` |
| Log files | `docs/build/logs.md` |
| Calling microservices from this API | `docs/build/api-gateway.md` |
| Signed requests and encrypted responses | `api-boilerplate/docs/request-signing.md`, `api-boilerplate/docs/response-encryption.md` |
| The web server layer and adding a page | `web-boilerplate/README.md` |
