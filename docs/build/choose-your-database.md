# Choose your database

The API works the same on **PostgreSQL**, **MySQL** and **SQL Server**. Pick one when you set up. One command does everything: the database, its tables, the first admin and, for PostgreSQL and MySQL, a read-only copy (a *read replica*).

| You want | Run this once, from the main folder | Read replica |
| --- | --- | --- |
| **PostgreSQL** (if you are not sure, take this one) | `node scripts/setup.mjs` | Made for you |
| **MySQL** | `node scripts/setup.mjs --db mysql` | Made for you |
| **SQL Server** | `node scripts/setup.mjs --db mssql` | Not locally, [see why](#why-sql-server-has-no-local-replica) |

Then start the app as usual: `node scripts/dev.mjs`.

You need Docker running. The first time takes longer, because Docker downloads the database.

## What the read replica does

It is a second database that copies the first one all the time. Long lists and reports are read from the copy, so saving stays fast. You do not change any code.

- Sign-in, permissions and everything you save always use the main database.
- If the copy stops, the app keeps working and reads from the main database.
- To see it, open `http://localhost:3000/api/health/ready`. It shows `"replica": "up"`.

Little memory on your computer? Leave the copy out: `node scripts/setup.mjs --no-replica`.

## Where each one listens

| Database | Main | Read replica | User | Database name |
| --- | --- | --- | --- | --- |
| PostgreSQL | `127.0.0.1:55440` | `127.0.0.1:55441` | `app` | `app` |
| MySQL | `127.0.0.1:33070` | `127.0.0.1:33071` | `app` | `app` |
| SQL Server | `127.0.0.1:14340` | none | `sa` | `app` |

The ports are unusual on purpose, so they do not clash with a database you already have. The passwords are in `api-boilerplate/.env` and are only for your own computer.

## Change to another database later

The setup never changes a settings file that already exists. To switch:

1. Stop the app (`Ctrl+C`).
2. Rename `api-boilerplate/.env` to `api-boilerplate/.env.old`.
3. Run the setup with the database you want, for example `node scripts/setup.mjs --db mysql`.
4. Copy your own values, such as email or Google keys, from `.env.old` to the new `.env`.

You start with empty tables and a new admin password, which the setup shows once. Your old data stays in the old database. Moving data from one kind of database to another is a separate job that this project does not do.

## Use a database you already have

On a server, or a database in the cloud, set these in `api-boilerplate/.env`:

```bash
# postgres, mysql or mssql
DB_TYPE=postgres
DB_HOST=db.example.com
# Usually 5432 (PostgreSQL), 3306 (MySQL) or 1433 (SQL Server)
DB_PORT=5432
DB_USERNAME=my_user
DB_PASSWORD=my_password
DB_NAME=my_database
DB_SSL=true

# Optional: read replicas you already have, separated by commas
DB_READ_REPLICAS=replica-1.example.com:5432,replica-2.example.com:5432
```

Then, in `api-boilerplate`, run `npm run setup`. It creates the database if it is missing, the tables and the first admin. The user needs the rights for that.

Give the replicas their own read-only user with `DB_REPLICA_USERNAME` and `DB_REPLICA_PASSWORD`. Without them, the main user is used.

## Why SQL Server has no local replica

SQL Server only offers a readable copy as part of an *Always On availability group*. That needs at least two SQL Servers (Microsoft asks for about 2 GB of memory each) and setup by hand. `setup.mjs` does not do it, so locally everything reads from the main database.

In production it works: set up the group, then put the readable server in `DB_READ_REPLICAS`. The steps are in [the database reference](../../api-boilerplate/docs/database.md#sql-server).

## Problems

| You see | Do this |
| --- | --- |
| `Docker is installed but not running` | Start Docker Desktop, wait until it says it is running, and run the setup again. |
| The database container did not start | Another program uses the port. `docker ps` shows which container has it. |
| `--db ... changed nothing` | You already have an `api-boilerplate/.env`. Follow [Change to another database later](#change-to-another-database-later). |
| `"replica": "down"` | Run the setup again: it starts the copy. The app works meanwhile. |

More detail for developers (what is read from a replica, how old it can be, indexes, pool sizes): [database reference](../../api-boilerplate/docs/database.md).
