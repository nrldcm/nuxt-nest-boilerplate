// Run with: node --test scripts/test/
// The Redis queue part of scripts/setup.mjs. No network and no Docker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { REDIS, applyEnvValues, localRedis, parseArgs, redisUpArgs, redisValues } from '../lib/setup-lib.mjs';

const root = join(import.meta.dirname, '..', '..');

describe('the Redis queue', () => {
  it('is on unless turned off', () => {
    assert.equal(parseArgs([]).redis, true);
    assert.equal(parseArgs(['--db', 'mssql']).redis, true);
    assert.equal(parseArgs(['--no-redis']).redis, false);
    assert.equal(parseArgs(['--no-redis', '--no-replica']).replica, false);
  });

  it('gives a new .env the address of the container, or nothing with --no-redis', () => {
    assert.deepEqual(redisValues(true), { REDIS_URL: REDIS.url });
    assert.deepEqual(redisValues(false), {});
    const text = applyEnvValues('A=1\nREDIS_URL=\nB=2\n', redisValues(true));
    assert.match(text, /^REDIS_URL=redis:\/\/:redis_dev_password@127\.0\.0\.1:56379$/m);
  });

  it('starts only the redis service and waits for its health check', () => {
    assert.deepEqual(redisUpArgs(), ['compose', 'up', '-d', '--wait', 'redis']);
  });

  it('recognises the local Redis that setup runs, and nothing else', () => {
    assert.deepEqual(localRedis('REDIS_URL=redis://:redis_dev_password@127.0.0.1:56379\n'), { port: 56379 });
    assert.deepEqual(localRedis('REDIS_URL=redis://localhost:56379'), { port: 56379 });
    assert.equal(localRedis('REDIS_URL=\n'), null);
    assert.equal(localRedis('# REDIS_URL=redis://127.0.0.1:56379\n'), null);
    assert.equal(localRedis('REDIS_URL=redis://cache.internal:56379'), null);
    assert.equal(localRedis('REDIS_URL=redis://127.0.0.1:6379'), null);
    assert.equal(localRedis('REDIS_URL=not a url'), null);
  });

  it('matches docker-compose.yml: port on 127.0.0.1, password, container name, volume, no eviction', () => {
    const compose = readFileSync(join(root, 'api-boilerplate', 'docker-compose.yml'), 'utf8');
    const redis = compose.slice(compose.indexOf('\n  redis:'), compose.indexOf('\nvolumes:'));
    assert.match(redis, new RegExp(`'127\\.0\\.0\\.1:${REDIS.port}:6379'`));
    assert.match(redis, new RegExp(`container_name: ${REDIS.container}`));
    assert.match(redis, /image: redis:\d+-alpine/);
    assert.match(redis, /appendonly\s+- 'yes'/);
    assert.match(redis, /noeviction/);
    assert.match(redis, /healthcheck:/);
    assert.match(redis, /redisdata:\/data/);
    assert.ok(REDIS.url.includes(`:${REDIS.port}`));
    const password = /redis:\/\/:([^@]+)@/.exec(REDIS.url)[1];
    assert.ok(redis.includes(`- ${password}`), 'the password in REDIS.url is the one the container uses');
  });

  it('is in the example settings with an empty address', () => {
    const example = readFileSync(join(root, 'api-boilerplate', '.env.example'), 'utf8');
    assert.match(example, /^REDIS_URL=$/m);
  });
});
