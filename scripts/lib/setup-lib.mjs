// The small, pure parts of scripts/setup.mjs and scripts/dev.mjs. No network and no Docker here,
// so scripts/test/ can check them with `node --test scripts/test/`.
import { randomBytes, randomInt } from 'node:crypto';
import net from 'node:net';

export const MIN_NODE_MAJOR = 26;

/**
 * The three databases the API supports, as docker-compose.yml starts them. `replica` is the read-only copy that lists and
 * reports are read from; `init` is a container that links the copy to the main database once and then ends. SQL Server has
 * none: its readable copies need a cluster (api-boilerplate/docs/database.md).
 */
export const DATABASES = {
  postgres: {
    service: 'postgres',
    profile: null,
    port: 55440,
    primaryContainer: 'api-boilerplate-postgres',
    values: {},
    replica: { service: 'postgres-replica', profile: 'replicas', port: 55441, container: 'api-boilerplate-postgres-replica', dataPath: '/var/lib/postgresql', slot: 'replica1' },
  },
  mysql: {
    service: 'mysql',
    profile: 'mysql',
    port: 33070,
    primaryContainer: 'api-boilerplate-mysql',
    values: { DB_TYPE: 'mysql', DB_PORT: '33070', DB_USERNAME: 'app', DB_PASSWORD: 'app_dev_password', DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' },
    replica: { service: 'mysql-replica', profile: 'mysql-replicas', port: 33071, init: 'mysql-replica-init', container: 'api-boilerplate-mysql-replica', dataPath: '/var/lib/mysql' },
  },
  mssql: {
    service: 'mssql',
    profile: 'mssql',
    port: 14340,
    values: { DB_TYPE: 'mssql', DB_PORT: '14340', DB_USERNAME: 'sa', DB_PASSWORD: 'App_dev_Passw0rd!' },
  },
};

/** The Redis of docker-compose.yml: the optional queue for emails and texts (docs/build/queue.md). */
export const REDIS = { service: 'redis', port: 56379, container: 'api-boilerplate-redis', url: 'redis://:redis_dev_password@127.0.0.1:56379' };

/** The value a NEW api .env gets for the queue; nothing when it is turned off with --no-redis. */
export function redisValues(withRedis = true) {
  return withRedis ? { REDIS_URL: REDIS.url } : {};
}

/** The docker arguments that start Redis and wait until its health check passes. */
export function redisUpArgs() {
  return ['compose', 'up', '-d', '--wait', REDIS.service];
}

/** The local Redis this .env text points at (the one setup starts), or null: none set, or another host or port. */
export function localRedis(envText) {
  const value = readEnvValue(envText, 'REDIS_URL');
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    return local && Number(url.port) === REDIS.port ? { port: REDIS.port } : null;
  } catch {
    return null;
  }
}

/** Reads the command line. Throws an Error with a plain message for anything it does not know. */
export function parseArgs(argv) {
  const result = { check: false, help: false, db: 'postgres', replica: true, redis: true, set: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check') result.check = true;
    else if (arg === '--no-redis') result.redis = false;
    else if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg === '--no-replica') result.replica = false;
    else if (arg === '--db' || arg.startsWith('--db=')) {
      const value = arg === '--db' ? argv[++i] : arg.slice(5);
      if (!Object.hasOwn(DATABASES, value ?? '')) throw new Error(`--db must be one of: ${Object.keys(DATABASES).join(', ')}.`);
      result.db = value;
    } else if (arg === '--set' || arg.startsWith('--set=')) {
      const value = arg === '--set' ? argv[++i] : arg.slice(6);
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(value ?? '');
      if (!match) throw new Error('--set needs the form NAME=value, for example --set PORT=3100.');
      result.set[match[1]] = match[2];
    } else throw new Error(`Unknown option ${arg}. Run with --help to see the options.`);
  }
  return result;
}

/** True when `version` (such as process.versions.node) is at least `minMajor`. */
export function nodeIsNewEnough(version, minMajor = MIN_NODE_MAJOR) {
  return Number.parseInt(String(version).split('.')[0], 10) >= minMajor;
}

/** A random secret of 64 URL-safe characters, for JWT_ACCESS_SECRET and the like. */
export function generateSecret() {
  return randomBytes(48).toString('base64url');
}

const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '-_.!@#%^*+=';

/** The API's password rules (api-boilerplate/src/common/validation.ts), so a test can check a password against them. */
export function passwordIssues(value) {
  const issues = [];
  if (value.length < 12) issues.push('at least 12 characters');
  if (value.length > 128) issues.push('at most 128 characters');
  if (!/[a-z]/.test(value)) issues.push('a lower-case letter');
  if (!/[A-Z]/.test(value)) issues.push('an upper-case letter');
  if (!/\d/.test(value)) issues.push('a digit');
  if (!/[^A-Za-z0-9]/.test(value)) issues.push('a symbol');
  if (/(.)\1{3,}/.test(value)) issues.push('no character 4 times in a row');
  return issues;
}

/** A random password of 24 characters that passes the rules, without look-alike letters and without quotes or shell characters. */
export function generatePassword(length = 24) {
  const all = LOWER + UPPER + DIGITS + SYMBOLS;
  const pick = (set) => set[randomInt(set.length)];
  for (;;) {
    const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SYMBOLS)];
    while (chars.length < length) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const password = chars.join('');
    if (passwordIssues(password).length === 0) return password;
  }
}

/**
 * Sets values in the text of a .env file. The first live line `KEY=old` is replaced by `KEY=value`; when there is
 * none, the first commented line `# KEY=old` is; when there is none either, the key is added at the end.
 * Line endings are kept. Returns the new text.
 */
export function applyEnvValues(text, values) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const missing = [];
  for (const [key, value] of Object.entries(values)) {
    let at = lines.findIndex((line) => line.startsWith(`${key}=`));
    if (at < 0) at = lines.findIndex((line) => new RegExp(`^#\\s*${key}=`).test(line));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else missing.push(`${key}=${value}`);
  }
  let result = lines.join(eol);
  if (missing.length > 0) {
    if (result !== '' && !result.endsWith(eol)) result += eol;
    result += missing.join(eol) + eol;
  }
  return result;
}

/** The value of a live (not commented) setting, or undefined. */
export function readEnvValue(text, key) {
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match && match[1] === key) return match[2].trim();
  }
  return undefined;
}

/** The port in an address such as http://localhost:3001 or http://localhost:3001,http://127.0.0.1:3001 (the first one counts). */
export function portOfUrl(value, fallback) {
  const first = String(value ?? '').split(',')[0].trim();
  try {
    const url = new URL(first);
    if (url.port) return Number(url.port);
    return url.protocol === 'https:' ? 443 : 80;
  } catch {
    return fallback;
  }
}

/** The docker arguments that start one database and wait until its health check passes. */
export function composeUpArgs(db) {
  const info = DATABASES[db];
  return ['compose', ...(info.profile ? ['--profile', info.profile] : []), 'up', '-d', '--wait', info.service];
}

/**
 * The docker commands that start the read-only copy: first the main database and the copy, then, where needed, the
 * container that links them. Empty when this database has no copy to start.
 */
export function replicaCommands(db) {
  const { service, replica } = DATABASES[db];
  if (!replica) return [];
  const profile = ['compose', '--profile', replica.profile];
  return [
    [...profile, 'up', '-d', '--wait', service, replica.service],
    ...(replica.init ? [[...profile, 'run', '--rm', '--no-deps', replica.init]] : []),
  ];
}

/** The docker command whose output tells whether the copy is really receiving changes (a passing health check does not). */
export function replicaStateCommand(db) {
  const { primaryContainer, replica } = DATABASES[db];
  if (!replica) return [];
  if (db === 'postgres') {
    const query = `SELECT wal_status || '|' || active FROM pg_replication_slots WHERE slot_name = '${replica.slot}'`;
    return ['exec', primaryContainer, 'psql', '-U', 'app', '-d', 'postgres', '-At', '-c', query];
  }
  return ['exec', replica.container, 'sh', '-c', 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "SHOW REPLICA STATUS\\G"'];
}

/**
 * Reads the output of replicaStateCommand(db). Returns undefined when the copy is receiving changes (however far behind),
 * otherwise a plain-words reason. A reason can be short-lived right after a start, so the caller looks again for a while.
 */
export function replicaProblem(db, output) {
  const text = String(output);
  if (db === 'postgres') {
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^\w+\|(true|false)$/.test(l));
    if (!line) return 'the main database has no replication slot for the copy';
    const [status, active] = line.split('|');
    if (status === 'lost') return 'the replication slot was invalidated (too much was written while the copy was stopped), so the copy can never catch up';
    return active === 'true' ? undefined : 'the copy is not connected to the main database';
  }
  const field = (name) => new RegExp(`^\\s*${name}:[ \\t]*(.*)$`, 'm').exec(text)?.[1].trim();
  const io = field('Replica_IO_Running');
  if (io === undefined) return 'replication is not set up on the copy';
  const sql = field('Replica_SQL_Running');
  const errors = [field('Last_IO_Error'), field('Last_SQL_Error')].filter((e) => e);
  if (io === 'Yes' && sql === 'Yes' && errors.length === 0) return undefined;
  return `replication on the copy is not running${errors.length > 0 ? `: ${errors[0].slice(0, 160)}` : ''}`;
}

/** The name of the Docker volume behind the copy's data folder, from `docker inspect -f '{{json .Mounts}}'`. Only a volume whose name ends in "replicadata" counts, so the main database's volume can never be chosen. */
export function replicaVolumeToRemove(mountsJson, destination) {
  let mounts;
  try {
    mounts = JSON.parse(String(mountsJson).trim());
  } catch {
    return undefined;
  }
  if (!Array.isArray(mounts)) return undefined;
  const mount = mounts.find((m) => m?.Type === 'volume' && m.Destination === destination && /replicadata$/.test(String(m.Name)));
  return mount?.Name;
}

/**
 * The docker commands that throw the copy away so that replicaCommands() can build it again: the copy's container and its
 * volume (by exact name), and for PostgreSQL its slot on the main database. Nothing here names a main database container or volume.
 */
export function replicaRepairCommands(db, volume) {
  const { primaryContainer, replica } = DATABASES[db];
  if (!replica) return [];
  const commands = [['rm', '-f', '-v', replica.container]];
  if (db === 'postgres') {
    const query = `SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE slot_name = '${replica.slot}' AND active_pid IS NOT NULL; SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = '${replica.slot}' AND NOT active`;
    commands.push(['exec', primaryContainer, 'psql', '-U', 'app', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', query]);
  }
  if (volume) commands.push(['volume', 'rm', volume]);
  return commands;
}

/** The values a NEW api .env needs for this database and, unless turned off, its read-only copy. */
export function databaseValues(db, withReplica = false) {
  const { values, replica } = DATABASES[db];
  return { ...values, ...(withReplica && replica ? { DB_READ_REPLICAS: `127.0.0.1:${replica.port}` } : {}) };
}

/** The local copy this .env text reads from, or null: none set, or one that setup does not run (another host or port). */
export function localReplica(envText) {
  const type = readEnvValue(envText, 'DB_TYPE') ?? 'postgres';
  const replica = DATABASES[type]?.replica;
  const hosts = (readEnvValue(envText, 'DB_READ_REPLICAS') ?? '').split(',').map((host) => host.trim());
  return replica && hosts.some((host) => host === `127.0.0.1:${replica.port}` || host === `localhost:${replica.port}`) ? { ...replica, type } : null;
}

/** Plain-words reason and fix for a failed step, from the last output of the command. Undefined when nothing is known. */
export function explainFailure(output) {
  if (/ECONNREFUSED|ETIMEDOUT|connect ECONN/i.test(output)) return 'The database did not answer. Check that its container is running (docker ps) and that DB_PORT in api-boilerplate/.env is the one it uses.';
  if (/password authentication failed|Access denied for user|Login failed for user/i.test(output)) return 'The database refused the user or password in api-boilerplate/.env (DB_USERNAME, DB_PASSWORD). They must match the container.';
  if (/SEED_ADMIN_PASSWORD/.test(output)) return 'SEED_ADMIN_PASSWORD in api-boilerplate/.env breaks the password rules (12 to 128 characters with a lower-case letter, an upper-case letter, a digit and a symbol).';
  if (/EADDRINUSE/.test(output)) return 'A port is already in use. See "Port in use" in docs/build/set-up.md.';
  if (/ENOSPC/.test(output)) return 'The disk is full. Free some space and run this again.';
  if (/EPERM|EACCES/.test(output)) return 'A file could not be written. Close programs that use the project folder and run this again.';
  return undefined;
}

/** The last `count` non-empty lines of some command output. */
export function tailLines(text, count = 12) {
  return String(text).split(/\r?\n/).filter((line) => line.trim() !== '').slice(-count);
}

/** Splits output into whole lines and puts a prefix in front of each, also when a chunk ends in the middle of a line. */
export function createLinePrefixer(prefix, write) {
  let rest = '';
  return {
    push(chunk) {
      rest += chunk;
      const parts = rest.split(/\r?\n/);
      rest = parts.pop() ?? '';
      for (const line of parts) write(`${prefix} ${line}\n`);
    },
    flush() {
      if (rest.trim() !== '') write(`${prefix} ${rest}\n`);
      rest = '';
    },
  };
}

/** True when something already listens on the port (on IPv4 or IPv6 localhost). */
export async function isPortOpen(port, host = '127.0.0.1') {
  const attempt = (address) =>
    new Promise((resolve) => {
      const socket = net.connect({ port, host: address });
      const done = (value) => {
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(1500, () => done(false));
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  if (await attempt(host)) return true;
  return host === '127.0.0.1' ? attempt('::1') : false;
}

/** Seconds as "42s" or "3m 05s". */
export function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
