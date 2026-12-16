# How it works

One job: give you a map of the code, so you know where to change things.

## The picture

```
Browser ──(encrypted POST /_rpc, sealed cookie)──▶ Web server (Nuxt) ──(Bearer token, signed, encrypted answers)──▶ API (NestJS) ──▶ Database
  :3001                                               :3001                                                        :3000          :55440
```

- The **browser** holds only a sealed, httpOnly cookie. It never sees a token and never calls the API.
- The **web server** keeps the tokens. It turns each named operation (`users.list`) into one API call.
- The **API** checks every permission, does the work, writes the audit entry and answers.
- The **database** is PostgreSQL, MySQL or SQL Server. The code is the same for all three.

## If you want to change X, go to Y

| You want to... | Go to |
| --- | --- |
| Add an API route | `api-boilerplate/src/<feature>/` (a module, a controller, a service). Copy `src/roles/`. |
| Add a permission | `api-boilerplate/src/access-control/permissions.ts` |
| Add a table | An entity in `src/<feature>/entities/`, added to `src/database/typeorm-options.ts`, plus one migration for each database in `src/database/migrations/<db>/` |
| Change who may do what | The dashboard: Roles and Access policies. Built-in roles: `api-boilerplate/src/database/seed.ts` |
| Write an audit entry | `AuditService.record()`. Plain labels: `src/audit/audit-labels.ts`. Docs: `api-boilerplate/docs/audit.md` |
| Add a setting or environment value | `api-boilerplate/src/config/env.ts` (API), `web-boilerplate/server/utils/env.ts` (web), then both `.env.example` files |
| Add a page | `web-boilerplate/app/pages/` |
| Add a menu entry | `web-boilerplate/app/layouts/default.vue` |
| Let a page call the API | `web-boilerplate/shared/rpc/contract.ts` and `web-boilerplate/server/rpc/registry.ts` |
| Change the look | `web-boilerplate/app/app.config.ts` and `app/assets/css/main.css` |
| Change the email design | `EMAIL_BRAND_NAME`, `EMAIL_BRAND_COLOR`, `EMAIL_LOGO_URL`. Preview: `npm run email:preview` in `api-boilerplate` |
| Change how sign-in works | `api-boilerplate/src/auth/`. Read `api-boilerplate/docs/identity-and-mfa.md` first |
| Let another app sign in | [Connect your app](connect-your-app.md) |

## The five rules of the code base

1. **A permission on every route.** A route with no `@RequirePermission(...)`, `@Public()` or `@Authenticated()` is denied. The web app only hides what a person cannot use. The API decides.
2. **Audit every change.** Every write calls `audit.record(...)` inside the same transaction as the change. If the audit entry fails, the change is rolled back.
3. **Migrations for three databases.** A table change needs one migration in each of `migrations/postgres`, `migrations/mysql` and `migrations/mssql`. Use the column helpers in `src/database/columns.ts`, never raw types in an entity.
4. **One RPC operation per call.** The browser calls a named operation. Each is declared once, with its input check, its result type, its permission and its one API call. There is no generic proxy.
5. **No secrets in the browser.** Tokens, keys and the API address stay on the web server. Put nothing secret in `NUXT_PUBLIC_*` values or in page code.

## Check your work

```bash
cd api-boilerplate
npm test
npm run lint
npm run typecheck
cd ../web-boilerplate
npm test
npm run lint
npm run typecheck
```

The API unit tests need no database. A few existing tests list every permission, resource and operation, so they fail until you add yours: that is on purpose. [Your first feature](your-first-feature.md) shows each one.

## Deeper reading

- `api-boilerplate/README.md` and `web-boilerplate/README.md`: each project.
- `api-boilerplate/docs/`: sign-in, audit, single sign-on, databases, request signing, response encryption.
