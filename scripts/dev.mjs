// Starts the API and the web app together, with prefixed output, and stops both on Ctrl+C.
//   node scripts/dev.mjs              API in watch mode (rebuilds when you save), web app with hot reload
//   node scripts/dev.mjs --no-watch   run the API once from its last build (api-boilerplate/dist)
// Run `node scripts/setup.mjs` first. Node built-ins only. Works on Windows, macOS and Linux.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLinePrefixer, formatDuration, isPortOpen, portOfUrl, readEnvValue } from './lib/setup-lib.mjs';

const root = join(import.meta.dirname, '..');
const apiDir = join(root, 'api-boilerplate');
const webDir = join(root, 'web-boilerplate');
const argv = process.argv.slice(2);
const watch = !argv.includes('--no-watch');

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('Usage: node scripts/dev.mjs [--no-watch]\n\nStarts the API and the web app. Press Ctrl+C to stop both.\n--no-watch runs the API once from its last build instead of rebuilding when you save.');
  process.exit(0);
}
const unknown = argv.filter((arg) => !['--no-watch', '--help', '-h'].includes(arg));
if (unknown.length > 0) {
  console.error(`Unknown option ${unknown[0]}. Run with --help to see the options.`);
  process.exit(2);
}

function stop(message) {
  console.error(message);
  process.exit(1);
}

const apiEnvFile = join(apiDir, '.env');
const webEnvFile = join(webDir, '.env');
if (!existsSync(apiEnvFile) || !existsSync(webEnvFile) || !existsSync(join(apiDir, 'node_modules')) || !existsSync(join(webDir, 'node_modules'))) {
  stop('The project is not set up yet. Run: node scripts/setup.mjs');
}
if (!watch && !existsSync(join(apiDir, 'dist', 'main.js'))) {
  stop('Build the API first: node scripts/setup.mjs (or, in api-boilerplate, npm run build).');
}

const apiText = readFileSync(apiEnvFile, 'utf8');
const webText = readFileSync(webEnvFile, 'utf8');
const apiPort = Number(readEnvValue(apiText, 'PORT') ?? 3000);
const webPort = portOfUrl(readEnvValue(webText, 'NUXT_APP_ORIGINS'), 3001);
const apiUrl = `http://localhost:${apiPort}`;
const webUrl = `http://localhost:${webPort}`;
const adminEmail = readEnvValue(apiText, 'SEED_ADMIN_EMAIL') ?? 'admin@example.com';

for (const [port, what, setting] of [
  [apiPort, 'the API', 'PORT in api-boilerplate/.env'],
  [webPort, 'the web app', 'the first address of NUXT_APP_ORIGINS in web-boilerplate/.env'],
]) {
  if (await isPortOpen(port)) {
    stop(`Port ${port} is already in use, so ${what} cannot start.\nThe port is chosen by ${setting}. Stop the other program, or change that setting (see "Moving the ports" in docs/build/set-up.md).`);
  }
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const tint = (code, text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : text);
const say = (text) => process.stdout.write(text);

const children = [];
let stopping = false;

function start(label, color, command, args, cwd, env = {}) {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = tint(color, `[${label}]`);
  const out = createLinePrefixer(prefix, say);
  const err = createLinePrefixer(prefix, say);
  child.stdout.on('data', (chunk) => out.push(String(chunk)));
  child.stderr.on('data', (chunk) => err.push(String(chunk)));
  child.on('error', (error) => stop(`Could not start ${label}: ${error.message}`));
  child.on('close', (code) => {
    out.flush();
    err.flush();
    if (stopping) return;
    say(`${prefix} stopped with code ${code}. Stopping the other one too.\n`);
    shutdown(1);
  });
  children.push(child);
  return child;
}

function killTree(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  say('\nStopping the API and the web app ...\n');
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 500).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));
// A parent that started this script with an IPC channel (the tests do) can ask it to stop.
process.on('message', (message) => {
  if (message === 'stop') shutdown(0);
});

// One JSON line per request would bury the useful lines; set AUDIT_LOG_STDOUT=true in your shell to get them back.
const apiEnv = { AUDIT_LOG_STDOUT: process.env.AUDIT_LOG_STDOUT ?? 'false' };
if (watch) start('api', '36', process.execPath, [join('node_modules', '@nestjs', 'cli', 'bin', 'nest.js'), 'start', '--watch'], apiDir, apiEnv);
else start('api', '36', process.execPath, [join('dist', 'main.js')], apiDir, apiEnv);
start('web', '35', process.execPath, [join('node_modules', 'nuxt', 'bin', 'nuxt.mjs'), 'dev', '--port', String(webPort)], webDir);

console.log(`Starting the API (${apiUrl}) and the web app (${webUrl}). The first start takes a minute.${watch ? ' The API rebuilds when you save a file.' : ''}\n`);

async function answers(url, ok) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return ok(response.status);
  } catch {
    return false;
  }
}

const began = Date.now();
const waiting = [
  { label: 'API', url: `${apiUrl}/api/health`, ok: (s) => s === 200, up: false },
  { label: 'Web app', url: `${webUrl}/login`, ok: (s) => s === 200, up: false },
];
while (!stopping && waiting.some((item) => !item.up)) {
  for (const item of waiting) {
    if (!item.up && (await answers(item.url, item.ok))) {
      item.up = true;
      say(`${tint('32', 'ok')}  ${item.label} answers at ${item.label === 'API' ? apiUrl : webUrl} (${formatDuration(Date.now() - began)})\n`);
    }
  }
  if (Date.now() - began > 5 * 60_000 && waiting.some((item) => !item.up)) {
    say(`${tint('33', 'Still waiting')} for ${waiting.filter((item) => !item.up).map((item) => item.label).join(' and ')} after 5 minutes. Read the lines above for the reason. Press Ctrl+C to stop.\n`);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (!stopping && waiting.every((item) => item.up)) {
  say(`\nBoth are running. Sign in at ${webUrl}/login as ${adminEmail}.\nSwagger (API docs): ${apiUrl}/docs\nPress Ctrl+C to stop both.\n\n`);
}
