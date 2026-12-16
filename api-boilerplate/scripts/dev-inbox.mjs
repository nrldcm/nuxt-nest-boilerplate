import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DataSource } from 'typeorm';

const root = join(import.meta.dirname, '..');
const fromDist = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
const args = process.argv.slice(2);
const once = args.includes('--once');
const recipient = args.find((arg) => !arg.startsWith('--'))?.toLowerCase();

if (!existsSync(join(root, 'dist/config/env.js'))) {
  console.error('Build the API first: npm run build');
  process.exit(1);
}
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const { loadEnv } = await fromDist('config/env.js');
const { typeOrmOptions } = await fromDist('database/typeorm-options.js');
const env = loadEnv();
if (env.NODE_ENV === 'production') {
  console.error('This command is for development only.');
  process.exit(1);
}

const dataSource = new DataSource({ ...typeOrmOptions(env, { primaryOnly: true }), logging: ['error'] });
await dataSource.initialize();
const outbox = dataSource.getRepository('NotificationOutboxEntity');
const seen = new Set();

function print(row) {
  const payload = row.payload ?? {};
  const links = Object.entries(payload).filter(([, value]) => typeof value === 'string' && /^https?:\/\//.test(value));
  console.log(`\n${row.createdAt.toLocaleTimeString()}  ${row.channel.toUpperCase()} to ${row.recipient}  ${row.subject ?? row.template}`);
  if (payload.code) console.log(`  CODE  ${payload.code}`);
  for (const [, link] of links) console.log(`  LINK  ${link}`);
  if (!payload.code && links.length === 0 && row.body) console.log(`  ${row.body.replace(/\s+/g, ' ').slice(0, 200)}`);
}

async function show(limit) {
  const rows = await outbox.find({ order: { createdAt: 'DESC' }, take: limit });
  for (const row of rows.reverse()) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (!recipient || row.recipient.toLowerCase().includes(recipient)) print(row);
  }
}

if (!env.NOTIFICATIONS_STORE_CONTENT) console.warn('Codes are hidden. Set NOTIFICATIONS_STORE_CONTENT=true in .env and restart the API.');
await show(once ? 20 : 5);
if (once) {
  await dataSource.destroy();
} else {
  console.log('\nWaiting for new codes and links. Press Ctrl+C to stop.');
  const timer = setInterval(() => show(50).catch((error) => console.error(error.message)), 1000);
  process.once('SIGINT', async () => {
    clearInterval(timer);
    await dataSource.destroy();
    process.exit(0);
  });
}
