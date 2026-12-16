# Set up

One job: get the API and the web app running on your computer, then sign in.

## You need

- **Node 26 or newer.** Check with `node -v`. Get it from <https://nodejs.org>, or run `nvm install 26`.
- **Docker.** It runs the database. Install Docker Desktop and start it.
- **Git.**

## The short way

```bash
git clone <your repository address> boilerplate
cd boilerplate
node scripts/setup.mjs
node scripts/dev.mjs
```

Open <http://localhost:3001/login>. Sign in with the email and password that `setup.mjs` printed at the end. The password is shown once. It is also saved as `SEED_ADMIN_PASSWORD` in `api-boilerplate/.env`.

Press Ctrl+C in the terminal to stop both servers.

You can run `node scripts/setup.mjs` again at any time. It only does what is missing and never changes a file that exists.

## What `setup.mjs` does

| Step | What happens |
| --- | --- |
| 1 | Checks that Node is 26 or newer. |
| 2 | Checks that Docker is installed and running. (It is not needed when a database already answers on the port.) |
| 3 | Makes `api-boilerplate/.env` and `web-boilerplate/.env` from the `.env.example` files, only when they do not exist. It makes new random secrets, a strong admin password, and turns on `NOTIFICATIONS_STORE_CONTENT` so you can read codes locally. |
| 4 | Runs `npm ci` in a project only when its `node_modules` folder is missing. |
| 5 | Starts the database container and waits until it is healthy. It also starts Redis, the optional queue for emails and texts, and sets `REDIS_URL` in a new `.env`. `node scripts/setup.mjs --no-redis` leaves it out; see [Message queue](queue.md). |
| 6 | Runs `npm run setup` in `api-boilerplate`: build, create the database, run the migrations, create the first admin. |

Each step prints one line. If one fails, it stops, says what failed and what to do, and you can run it again.

To see what is ready without changing anything:

```bash
node scripts/setup.mjs --check
```

## What `dev.mjs` does

It starts the API (<http://localhost:3000>) and the web app (<http://localhost:3001>) together. Lines start with `[api]` or `[web]`. It says when both answer. The API rebuilds and restarts when you save a file; the web app reloads by itself.

To run the API once from its last build, without watching files: `node scripts/dev.mjs --no-watch`.

The API prints no line per request here. To see them, set `AUDIT_LOG_STDOUT=true` in your terminal before you start it.

## Codes and links by email or text

Locally, messages are stored, not sent. In a second terminal:

```bash
cd api-boilerplate
npm run dev:inbox
```

It shows each code and link as it arrives. It needs the API built and `NOTIFICATIONS_STORE_CONTENT=true` (the setup script sets it).

## Use another database

PostgreSQL is the default. For MySQL or SQL Server, a read replica, or a database you already run, see [Choose your database](choose-your-database.md).

## Moving the ports

To start with other ports, give them to the first run:

```bash
node scripts/setup.mjs --set PORT=3100 --set WEB_BASE_URL=http://localhost:3101 --set NUXT_API_BASE_URL=http://localhost:3100 --set NUXT_APP_ORIGINS=http://localhost:3101
```

To move them later, edit the files. These four must agree:

| Setting | File | Means |
| --- | --- | --- |
| `PORT` | `api-boilerplate/.env` | The port of the API. |
| `NUXT_API_BASE_URL` | `web-boilerplate/.env` | Where the web server finds the API. Same port as `PORT`. |
| `NUXT_APP_ORIGINS` | `web-boilerplate/.env` | The addresses people open the web app at. The port of the first one is the web app's port. |
| `WEB_BASE_URL` | `api-boilerplate/.env` | The web app's address, used in email links. Same as the first `NUXT_APP_ORIGINS`. |

Also set `OAUTH_REDIRECT_URIS` if you use Google or Facebook sign-in. The database port is fixed by `docker-compose.yml`.

## The manual way

Do this if you do not want the scripts. Run it in two terminals.

1. Install both projects:

   ```bash
   cd api-boilerplate
   npm ci
   cd ../web-boilerplate
   npm ci
   cd ..
   ```

2. Copy the settings. In Git Bash, macOS or Linux:

   ```bash
   cp api-boilerplate/.env.example api-boilerplate/.env
   cp web-boilerplate/.env.example web-boilerplate/.env
   ```

   In PowerShell use `Copy-Item` with the same two paths.

3. Put a random value in each of `JWT_ACCESS_SECRET`, `MFA_ENCRYPTION_KEY` and `OTP_PEPPER` (API file) and `NUXT_SESSION_PASSWORD` (web file). Make one with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

   Also set `SEED_ADMIN_PASSWORD` in the API file to a strong password: 12 or more characters with a lower-case letter, an upper-case letter, a digit and a symbol. Do this before the first run. Changing `MFA_ENCRYPTION_KEY` later makes saved authenticator secrets unreadable.

4. Start the database and prepare it (terminal 1):

   ```bash
   cd api-boilerplate
   docker compose up -d --wait postgres
   npm run setup
   npm start
   ```

5. Start the web app (terminal 2):

   ```bash
   cd web-boilerplate
   npm run dev
   ```

6. Sign in at <http://localhost:3001/login>.

## Problems and fixes

| You see | Do this |
| --- | --- |
| `Port 3000 is already in use` | Another program uses it. Stop that program, or move the ports (above). The message tells which setting chooses the port. |
| `Docker is installed but not running` | Start Docker Desktop. Wait until it says it is running. Run the script again. |
| `Docker is not installed` | Install Docker Desktop. Or point `DB_HOST` and `DB_PORT` at a database you already run, and start it yourself. |
| `Build the API first` | The API has not been built. Run `node scripts/setup.mjs`, or in `api-boilerplate` run `npm run build`. |
| The database is not answering | Run `docker ps`. The container `api-boilerplate-postgres` should say `healthy`. Check `DB_PORT` in `api-boilerplate/.env`. |
| Password refused when the database starts | `DB_USERNAME` and `DB_PASSWORD` must match the container. See the table above. |
| No code arrives by email or text | Locally nothing is sent. Run `npm run dev:inbox` in `api-boilerplate`. Check `NOTIFICATIONS_STORE_CONTENT=true`, then restart the API. |
| The API keeps restarting | Read the `[api]` lines above the restart. In watch mode a build error restarts it. A wrong value in `.env` stops it with a message that names the setting. |
| Sign-in widget stays grey | The bot check loads from Cloudflare. It needs internet. |
| Lost the admin password | It is `SEED_ADMIN_PASSWORD` in `api-boilerplate/.env`. Changing it there after the first seed does not change the account: use Forgot password, or ask another admin. |

## Next

- [How it works](how-it-works.md)
- [Your first feature](your-first-feature.md)
- [Sign in with Google or Facebook](google-and-facebook.md)
