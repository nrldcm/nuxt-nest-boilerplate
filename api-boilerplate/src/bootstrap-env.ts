import { existsSync } from 'node:fs';

process.env.TZ = 'UTC';

const file = process.env.ENV_FILE ?? '.env';
if (existsSync(file)) process.loadEnvFile(file);
