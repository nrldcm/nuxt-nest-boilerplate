#!/usr/bin/env node
// Writes the OpenAPI document to openapi.json (for client code generators and API docs).
// Usage: npm run build && npm run openapi:export [-- <output file>]
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const output = resolve(process.argv[2] ?? 'openapi.json');
const dist = (path) => pathToFileURL(resolve(ROOT, 'dist', path)).href;

await import(dist('bootstrap-env.js'));
const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import(dist('app.module.js'));
const { configureApp, buildOpenApiDocument } = await import(dist('app.setup.js'));
const { env } = await import(dist('config/env.js'));

const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
configureApp(app, { ...env(), SWAGGER_ENABLED: false });
await app.init();
const document = buildOpenApiDocument(app);
writeFileSync(output, `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.log(`Wrote ${output} (${Object.keys(document.paths).length} paths)`);
