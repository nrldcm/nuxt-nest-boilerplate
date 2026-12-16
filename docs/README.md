# Documentation

Two tracks: plain-language guides for people who use and manage the app, and technical pages for people who build and run it.

## Where do you want to start?

| I am someone who... | Start here |
| --- | --- |
| **Uses the app**: signs in, sets up codes, reads notifications | [Using the app](guide/using-the-app.md) |
| **Manages people and settings**: adds people, sets roles, reads the records | [Managing people](guide/managing-people.md), then [Settings and records](guide/settings-and-records.md) |
| **Decides whether to adopt this**: owner or manager | [Overview](guide/overview.md) |
| **Builds on it**: developer | [Set up](build/set-up.md), then [Your first feature](build/your-first-feature.md) |
| **Wants MySQL or SQL Server** instead of PostgreSQL | [Choose your database](build/choose-your-database.md) |
| **Connects another app** to sign in through it | [Connect your app](build/connect-your-app.md) |
| **Sends many emails and texts**, or wants requests that never wait for a provider | [Message queue](build/queue.md) |
| **Puts this in front of microservices** as an API gateway | [Use it as a gateway](build/api-gateway.md) |
| **Uses an AI assistant** on this code | [`AGENTS.md`](../AGENTS.md): what the assistant reads first |
| **Looks for what a server did**: errors, slow requests, one request's trail | [Log files](build/logs.md) |
| **Runs the servers** | [Go live](build/go-live.md) |
| Has a problem | [Help and glossary](guide/help.md) |

## The guide (no technical knowledge needed)

1. [Overview](guide/overview.md): what it does, why it is safe, what to decide before launch.
2. [Using the app](guide/using-the-app.md): first sign-in, codes, devices, password, notifications.
3. [Managing people](guide/managing-people.md): people, approvals, roles, access policies, recovery.
4. [Settings and records](guide/settings-and-records.md): switches, maintenance, audit records, connected apps.
5. [Help and glossary](guide/help.md): problems and answers, and the words used in the app.

## Technical references

- [`api-boilerplate/docs/identity-and-mfa.md`](../api-boilerplate/docs/identity-and-mfa.md): sign-in, verification, devices, sessions, notifications, System console, planned activities, feature switches.
- [`api-boilerplate/docs/audit.md`](../api-boilerplate/docs/audit.md): audit trail, audit logs, request logs, retention.
- [`api-boilerplate/docs/sso.md`](../api-boilerplate/docs/sso.md): single sign-on.
- [`api-boilerplate/docs/database.md`](../api-boilerplate/docs/database.md): databases, replicas, indexes.
- [`api-boilerplate/docs/request-signing.md`](../api-boilerplate/docs/request-signing.md) and [`api-boilerplate/docs/response-encryption.md`](../api-boilerplate/docs/response-encryption.md): the link between the web server and the API.
- [`api-boilerplate/README.md`](../api-boilerplate/README.md) and [`web-boilerplate/README.md`](../web-boilerplate/README.md): each project.
- [`examples/sso-sample-app/README.md`](../examples/sso-sample-app/README.md): a small app that signs in through it.
- [`CHANGELOG.md`](../CHANGELOG.md): what changed in each version.
