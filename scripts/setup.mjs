// Sets the project up so that `node scripts/dev.mjs` works. Safe to run again at any time.
//   node scripts/setup.mjs                 set everything up (PostgreSQL)
//   node scripts/setup.mjs --db mysql      use MySQL (or mssql) instead; only read when .env files are created
//   node scripts/setup.mjs --no-replica    without the read-only copy of the database
//   node scripts/setup.mjs --no-redis      without the Redis queue for emails and texts
//   node scripts/setup.mjs --check         only report what is ready and what is missing
//   node scripts/setup.mjs --set PORT=3100 put a value in the .env files this run creates (repeat it for more)
// Node built-ins only. Works on Windows, macOS and Linux.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureReplica } from './lib/replica.mjs';
import {
  DATABASES,
  applyEnvValues,
  composeUpArgs,
  databaseValues,
  explainFailure,
  formatDuration,
  generatePassword,
  generateSecret,
  isPortOpen,
  localReplica,
  nodeIsNewEnough,
  parseArgs,
  portOfUrl,
  localRedis,
  readEnvValue,
  redisUpArgs,
  redisValues,
  tailLines,
} from './lib/setup-lib.mjs';

const root = join(import.meta.dirname, '..');
const api = { name: 'api-boilerplate', dir: join(root, 'api-boilerplate') };
const web = { name: 'web-boilerplate', dir: join(root, 'web-boilerplate') };
const RETRY = 'Fix that, then run `node scripts/setup.mjs` again. It is safe to repeat.';

const HELP = `Usage: node scripts/setup.mjs [--db postgres|mysql|mssql] [--no-replica] [--no-redis] [--set NAME=value] [--check]

  (no option)   Set up everything: settings files, packages, database, tables, first admin.
  --check       Only report what is ready and what is missing. Changes nothing.
  --db NAME     Database for new settings files: postgres (default), mysql or mssql.
  --no-replica  Do not make a read-only copy of the database. PostgreSQL and MySQL get one by default;
                SQL Server never does, because its copies need a cluster.
  --no-redis    Do not start Redis and do not set REDIS_URL. Emails and texts are then sent without a queue.
  --set A=b     A value for the settings files this run creates, for example --set PORT=3100.
                Existing files are never changed.`;

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (args.help) {
  console.log(HELP);
  process.exit(0);
}

const envPath = (project) => join(project.dir, '.env');
const readText = (path) => readFileSync(path, 'utf8');
const rel = (path) => path.slice(root.length + 1).replaceAll('\\', '/');

function fail(what, how, output) {
  console.error('');
  console.error(`Stopped: ${what}`);
  if (output) {
    const lines = tailLines(output);
    if (lines.length > 0) {
      console.error('The last lines it printed:');
      for (const line of lines) console.error(`  ${line}`);
    }
    const reason = explainFailure(output);
    if (reason) console.error(reason);
  }
  console.error(how ?? RETRY);
  process.exit(1);
}

/** Runs a command, collects its output, and resolves with { code, output }. A command line string runs in a shell. */
function run(command, argv, options = {}) {
  return new Promise((resolve) => {
    const child = options.shell
      ? spawn(command, { cwd: options.cwd, shell: true, windowsHide: true })
      : spawn(command, argv, { cwd: options.cwd, windowsHide: true });
    let output = '';
    child.stdout?.on('data', (chunk) => (output += chunk));
    child.stderr?.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ code: 1, output: `${output}${error.message}` }));
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

function dockerState() {
  const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (result.error?.code === 'ENOENT') return 'missing';
  return result.status === 0 ? 'running' : 'stopped';
}

const DOCKER_FIX = {
  missing: 'Docker is not installed. Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it.',
  stopped: 'Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then try again.',
};

/** Which database and port the api settings point to: the .env when it exists, otherwise what a new one would get. */
function databasePlan() {
  const file = envPath(api);
  if (existsSync(file)) {
    const text = readText(file);
    const type = readEnvValue(text, 'DB_TYPE') ?? 'postgres';
    return { type, host: readEnvValue(text, 'DB_HOST') ?? '127.0.0.1', port: Number(readEnvValue(text, 'DB_PORT') ?? DATABASES[type]?.port ?? 55440), exists: true };
  }
  const port = Number(args.set.DB_PORT ?? DATABASES[args.db].port);
  return { type: args.db, host: args.set.DB_HOST ?? '127.0.0.1', port, exists: false };
}

function addresses() {
  const apiText = existsSync(envPath(api)) ? readText(envPath(api)) : '';
  const webText = existsSync(envPath(web)) ? readText(envPath(web)) : '';
  const apiPort = Number(readEnvValue(apiText, 'PORT') ?? 3000);
  const webPort = portOfUrl(readEnvValue(webText, 'NUXT_APP_ORIGINS'), 3001);
  return {
    apiUrl: `http://localhost:${apiPort}`,
    webUrl: `http://localhost:${webPort}`,
    adminEmail: readEnvValue(apiText, 'SEED_ADMIN_EMAIL') ?? 'admin@example.com',
  };
}

// ---------------------------------------------------------------------------------------------- --check

async function check() {
  const rows = [];
  const add = (ok, text, fix) => rows.push({ ok, text, fix });

  add(nodeIsNewEnough(process.versions.node), `Node ${process.versions.node}`, 'Install Node 26 or newer (https://nodejs.org). With nvm: `nvm install 26`.');
  const plan = databasePlan();
  const dbAnswers = await isPortOpen(plan.port);
  const docker = dockerState();
  add(docker === 'running' || dbAnswers, docker === 'running' ? 'Docker is running' : 'Docker is not running, but a database already answers', DOCKER_FIX[docker] ?? '');
  for (const project of [api, web]) {
    add(existsSync(envPath(project)), `${project.name}/.env`, 'Run `node scripts/setup.mjs`: it creates the file.');
    add(existsSync(join(project.dir, 'node_modules')), `${project.name}/node_modules (packages)`, 'Run `node scripts/setup.mjs`: it installs them.');
  }
  add(dbAnswers, `Database answers on ${plan.host}:${plan.port} (${plan.type})`, 'Run `node scripts/setup.mjs`: it starts the database container.');
  const copy = existsSync(envPath(api)) ? localReplica(readText(envPath(api))) : null;
  const queue = existsSync(envPath(api)) ? localRedis(readText(envPath(api))) : null;
  if (queue) add(await isPortOpen(queue.port), `Redis answers on 127.0.0.1:${queue.port}`, 'Run `node scripts/setup.mjs`: it starts Redis. The app also works without it: messages are sent without a queue.');
  if (copy) add(await isPortOpen(copy.port), `Read-only copy answers on 127.0.0.1:${copy.port}`, 'Run `node scripts/setup.mjs`: it starts the copy. The app also works without it.');
  add(existsSync(join(api.dir, 'dist', 'main.js')), 'API is built (api-boilerplate/dist)', 'Run `node scripts/setup.mjs`: it builds the API and prepares the database.');

  for (const row of rows) console.log(`${row.ok ? '  ok       ' : '  missing  '}${row.text}${row.ok ? '' : `\n             ${row.fix}`}`);
  const missing = rows.filter((row) => !row.ok).length;
  console.log(missing === 0 ? '\nEverything is ready. Start with: node scripts/dev.mjs' : `\n${missing} thing${missing === 1 ? ' is' : 's are'} missing. Run: node scripts/setup.mjs`);
  process.exit(missing === 0 ? 0 : 1);
}

// ---------------------------------------------------------------------------------------------- setup

const TOTAL = 8;
let stepNumber = 0;
function step(label) {
  stepNumber += 1;
  process.stdout.write(`[${stepNumber}/${TOTAL}] ${label} ... `);
}
const done = (text) => console.log(text);

async function setup() {
  const started = Date.now();
  console.log('Setting up the boilerplate. Run it again at any time: it only does what is missing.\n');

  step('Node version');
  if (!nodeIsNewEnough(process.versions.node)) {
    console.log('too old');
    fail(`Node ${process.versions.node} is too old. This project needs Node 26 or newer.`, 'Install Node 26 (https://nodejs.org, or `nvm install 26`), open a new terminal and run `node scripts/setup.mjs` again.');
  }
  done(`Node ${process.versions.node}`);

  step('Docker');
  const plan = databasePlan();
  const docker = dockerState();
  const dbAlready = await isPortOpen(plan.port, plan.host === 'localhost' ? '127.0.0.1' : plan.host);
  if (docker !== 'running' && !dbAlready) {
    console.log(docker);
    fail(DOCKER_FIX[docker]);
  }
  done(docker === 'running' ? 'running' : 'not running, but a database already answers, so it is not needed');

  step('Settings files');
  const created = [];
  let adminPassword;
  for (const project of [api, web]) {
    const target = envPath(project);
    if (existsSync(target)) continue;
    const example = `${target}.example`;
    if (!existsSync(example)) {
      console.log('failed');
      fail(`${rel(example)} is missing, so ${rel(target)} cannot be created.`, 'Get the file back from the repository (git checkout) and run `node scripts/setup.mjs` again.');
    }
    const text = readText(example);
    // A --set value goes only into the file whose example has that setting (also as a commented line).
    const mine = Object.fromEntries(Object.entries(args.set).filter(([key]) => new RegExp(`^(#\\s*)?${key}=`, 'm').test(text)));
    let values;
    if (project === api) {
      adminPassword = generatePassword();
      values = {
        ...databaseValues(args.db, args.replica),
        ...redisValues(args.redis),
        ...mine,
        JWT_ACCESS_SECRET: generateSecret(),
        MFA_ENCRYPTION_KEY: generateSecret(),
        OTP_PEPPER: generateSecret(),
        SEED_ADMIN_PASSWORD: adminPassword,
        NOTIFICATIONS_STORE_CONTENT: 'true',
      };
    } else {
      values = { ...mine, NUXT_SESSION_PASSWORD: generateSecret() };
    }
    writeFileSync(target, applyEnvValues(text, values));
    created.push(rel(target));
  }
  if (created.length === 0) done('already there, left as they are');
  else done(`created ${created.join(' and ')}`);
  if (!created.includes('api-boilerplate/.env')) adminPassword = undefined;
  if (args.db !== 'postgres' && !created.includes('api-boilerplate/.env') && databasePlan().type !== args.db) {
    console.log(`         Note: api-boilerplate/.env already says DB_TYPE=${databasePlan().type}, so --db ${args.db} changed nothing. Edit that file yourself, or delete it and run this again.`);
  }

  step('Packages');
  const installed = [];
  for (const project of [api, web]) {
    if (existsSync(join(project.dir, 'node_modules'))) continue;
    const result = await run('npm ci --no-audit --no-fund', [], { cwd: project.dir, shell: true });
    if (result.code !== 0) {
      console.log('failed');
      fail(`npm ci failed in ${project.name}.`, `Check your internet connection and run \`node scripts/setup.mjs\` again. To see everything npm says: cd ${project.name} and run \`npm ci\`.`, result.output);
    }
    installed.push(project.name);
  }
  done(installed.length === 0 ? 'already installed' : `installed for ${installed.join(' and ')}`);

  const current = databasePlan();
  step(`Database (${current.type}, port ${current.port})`);
  if (await isPortOpen(current.port, current.host === 'localhost' ? '127.0.0.1' : current.host)) {
    done('already answering, nothing to start');
  } else {
    process.stdout.write('starting the container (the first time it downloads an image: a few minutes) ... ');
    const result = await run('docker', composeUpArgs(current.type), { cwd: api.dir });
    if (result.code !== 0) {
      console.log('failed');
      fail('the database container did not start.', `Check that port ${current.port} is free (docker ps shows who uses it), then run \`node scripts/setup.mjs\` again.`, result.output);
    }
    done('healthy');
  }

  step('Queue for emails and texts (Redis)');
  const queue = localRedis(readText(envPath(api)));
  if (!queue) {
    done('not used (REDIS_URL is empty or points elsewhere), so messages are sent without a queue');
  } else if (await isPortOpen(queue.port)) {
    done('already answering, nothing to start');
  } else if (dockerState() !== 'running') {
    done('skipped, because Docker is not running. Messages are sent without a queue until Redis is there');
  } else {
    const result = await run('docker', redisUpArgs(), { cwd: api.dir });
    // Redis is optional: when it does not start, the app still works, so setup goes on.
    done(result.code === 0 ? `healthy on port ${queue.port}` : `did not start, so messages are sent without a queue. Run \`docker compose up -d redis\` in api-boilerplate to see why`);
  }

  const copyStep = async () => {
    step('Read-only copy of the database');
    const text = readText(envPath(api));
    const copy = localReplica(text);
    if (!copy) {
      const type = readEnvValue(text, 'DB_TYPE') ?? 'postgres';
      done(type === 'mssql' ? 'not available for SQL Server (it needs a second server, set up by hand), so everything reads from the main database' : 'not used (DB_READ_REPLICAS is empty)');
      return;
    }
    if (dockerState() !== 'running') {
      done('skipped, because Docker is not running. The app reads from the main database until the copy is there');
      return;
    }
    const result = await ensureReplica(copy.type, (argv) => run('docker', argv, { cwd: api.dir }), (text) => process.stdout.write(text));
    if (!result.ok) {
      console.log('failed');
      fail(`the read-only copy does not work: ${result.reason}.`, 'The app also works without it: empty DB_READ_REPLICAS in api-boilerplate/.env and run `node scripts/setup.mjs` again.', result.output);
    }
    done(`${result.repaired ? 'made again, ' : ''}ready on port ${copy.port}`);
  };

  step('Build, create tables and first admin');
  const built = await run('npm run setup', [], { cwd: api.dir, shell: true });
  if (built.code !== 0) {
    console.log('failed');
    fail('`npm run setup` failed in api-boilerplate.', 'To see everything it says: cd api-boilerplate and run `npm run setup`. Then run `node scripts/setup.mjs` again.', built.output);
  }
  done('done');

  // After the tables exist, so the copy starts complete.
  await copyStep();

  const { apiUrl, webUrl, adminEmail } = addresses();
  console.log(`\nReady in ${formatDuration(Date.now() - started)}.\n`);
  console.log(`  Web app    ${webUrl}/login`);
  console.log(`  API        ${apiUrl}   (docs: ${apiUrl}/docs)`);
  console.log(`  Admin      ${adminEmail}`);
  if (adminPassword) {
    console.log(`  Password   ${adminPassword}`);
    console.log('             Shown once. It is also saved as SEED_ADMIN_PASSWORD in api-boilerplate/.env.');
  } else {
    console.log('  Password   the SEED_ADMIN_PASSWORD in api-boilerplate/.env (it was made on an earlier run)');
  }
  console.log('\nNext: node scripts/dev.mjs');
}

if (args.check) await check();
else await setup();
