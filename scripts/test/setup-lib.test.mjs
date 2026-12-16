// Run with: node --test scripts/test/
// These tests need no network and no Docker.
import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import {
  applyEnvValues,
  composeUpArgs,
  createLinePrefixer,
  databaseValues,
  explainFailure,
  formatDuration,
  generatePassword,
  generateSecret,
  isPortOpen,
  nodeIsNewEnough,
  localReplica,
  parseArgs,
  replicaCommands,
  passwordIssues,
  portOfUrl,
  readEnvValue,
  tailLines,
} from '../lib/setup-lib.mjs';

describe('the read-only copy', () => {
  it('is on unless turned off', () => {
    assert.equal(parseArgs(['--db', 'mysql']).replica, true);
    assert.equal(parseArgs(['--no-replica']).replica, false);
  });

  it('starts with the main database, and MySQL links the two once', () => {
    assert.deepEqual(replicaCommands('postgres'), [['compose', '--profile', 'replicas', 'up', '-d', '--wait', 'postgres', 'postgres-replica']]);
    assert.deepEqual(replicaCommands('mysql'), [
      ['compose', '--profile', 'mysql-replicas', 'up', '-d', '--wait', 'mysql', 'mysql-replica'],
      ['compose', '--profile', 'mysql-replicas', 'run', '--rm', '--no-deps', 'mysql-replica-init'],
    ]);
    assert.deepEqual(replicaCommands('mssql'), []);
  });

  it('is only managed when the settings point to the local one', () => {
    assert.equal(localReplica('DB_TYPE=postgres\nDB_READ_REPLICAS=127.0.0.1:55441\n').port, 55441);
    assert.equal(localReplica('DB_TYPE=mysql\nDB_READ_REPLICAS=localhost:33071\n').init, 'mysql-replica-init');
    assert.equal(localReplica('DB_TYPE=mysql\nDB_READ_REPLICAS=127.0.0.1:55441\n'), null);
    assert.equal(localReplica('DB_TYPE=postgres\nDB_READ_REPLICAS=replica-1.example.com:5432\n'), null);
    assert.equal(localReplica('DB_TYPE=postgres\n# DB_READ_REPLICAS=127.0.0.1:55441\n'), null);
    assert.equal(localReplica('DB_TYPE=mssql\nDB_READ_REPLICAS=\n'), null);
  });
});

describe('parseArgs', () => {
  it('has safe defaults', () => {
    assert.deepEqual(parseArgs([]), { check: false, help: false, db: 'postgres', replica: true, redis: true, set: {} });
  });
  it('reads --check, --db and --set in both spellings', () => {
    const args = parseArgs(['--check', '--db', 'mysql', '--set', 'PORT=3100', '--set=DB_NAME=other']);
    assert.equal(args.check, true);
    assert.equal(args.db, 'mysql');
    assert.deepEqual(args.set, { PORT: '3100', DB_NAME: 'other' });
    assert.equal(parseArgs(['--db=mssql']).db, 'mssql');
  });
  it('keeps an equals sign inside a --set value', () => {
    assert.deepEqual(parseArgs(['--set', 'A=b=c']).set, { A: 'b=c' });
  });
  it('refuses an unknown database, a bad --set and an unknown option', () => {
    assert.throws(() => parseArgs(['--db', 'oracle']), /--db must be one of/);
    assert.throws(() => parseArgs(['--db']), /--db must be one of/);
    assert.throws(() => parseArgs(['--set', 'port=1']), /NAME=value/);
    assert.throws(() => parseArgs(['--set']), /NAME=value/);
    assert.throws(() => parseArgs(['--nope']), /Unknown option --nope/);
  });
});

describe('nodeIsNewEnough', () => {
  it('needs Node 26', () => {
    assert.equal(nodeIsNewEnough('26.0.0'), true);
    assert.equal(nodeIsNewEnough('26.15.0'), true);
    assert.equal(nodeIsNewEnough('27.1.0'), true);
    assert.equal(nodeIsNewEnough('24.9.0'), false);
    assert.equal(nodeIsNewEnough('8.0.0'), false);
  });
});

describe('secrets', () => {
  it('are long, URL safe and different every time', () => {
    const a = generateSecret();
    const b = generateSecret();
    assert.match(a, /^[A-Za-z0-9_-]{64}$/);
    assert.notEqual(a, b);
  });
});

describe('generatePassword', () => {
  it('passes the API password rules every time', () => {
    for (let i = 0; i < 300; i++) assert.deepEqual(passwordIssues(generatePassword()), []);
  });
  it('is 24 characters, without quotes, spaces or shell characters', () => {
    for (let i = 0; i < 100; i++) {
      const password = generatePassword();
      assert.equal(password.length, 24);
      assert.match(password, /^[A-Za-z0-9\-_.!@#%^*+=]+$/);
    }
  });
  it('is different every time', () => {
    assert.notEqual(generatePassword(), generatePassword());
  });
  it('has a check that catches a weak password', () => {
    assert.ok(passwordIssues('short').length > 0);
    assert.ok(passwordIssues('alllowercase1234!').includes('an upper-case letter'));
    assert.deepEqual(passwordIssues('Abcdef-ghijk-1234'), []);
    assert.ok(passwordIssues('Abcdef-1111-xyz').includes('no character 4 times in a row'));
  });
});

describe('applyEnvValues', () => {
  const example = ['# Database', 'DB_TYPE=postgres', 'DB_PORT=55440', '# SSO_ISSUER=http://localhost:3001', 'JWT_ACCESS_SECRET=change-me', ''].join('\n');

  it('replaces a live line and keeps everything else', () => {
    const out = applyEnvValues(example, { JWT_ACCESS_SECRET: 'abc' });
    assert.equal(out, example.replace('change-me', 'abc'));
  });
  it('turns a commented line into a live one', () => {
    assert.match(applyEnvValues(example, { SSO_ISSUER: 'https://x.example' }), /^SSO_ISSUER=https:\/\/x\.example$/m);
  });
  it('prefers a live line over an earlier comment', () => {
    const text = '# PORT=1\nPORT=2\n';
    assert.equal(applyEnvValues(text, { PORT: '9' }), '# PORT=1\nPORT=9\n');
  });
  it('adds a key that is not there, at the end', () => {
    const out = applyEnvValues('A=1', { NEW_ONE: 'x' });
    assert.equal(out, 'A=1\nNEW_ONE=x\n');
  });
  it('keeps Windows line endings', () => {
    const out = applyEnvValues('A=1\r\nB=2\r\n', { A: '9', C: '3' });
    assert.equal(out, 'A=9\r\nB=2\r\nC=3\r\n');
  });
  it('does not match a longer name that only starts the same', () => {
    assert.equal(applyEnvValues('DB_PORT_EXTRA=1\n', { DB_PORT: '5' }), 'DB_PORT_EXTRA=1\nDB_PORT=5\n');
  });
  it('writes values that contain symbols as they are', () => {
    assert.equal(applyEnvValues('P=old\n', { P: 'Aa1!#%^*+=_-.' }), 'P=Aa1!#%^*+=_-.\n');
  });
});

describe('readEnvValue', () => {
  it('reads live settings only', () => {
    const text = '# PORT=1\nPORT=3000\nHOST=0.0.0.0\n';
    assert.equal(readEnvValue(text, 'PORT'), '3000');
    assert.equal(readEnvValue(text, 'MISSING'), undefined);
    assert.equal(readEnvValue('# ONLY=commented\n', 'ONLY'), undefined);
  });
});

describe('portOfUrl', () => {
  it('reads the port of the first address', () => {
    assert.equal(portOfUrl('http://localhost:3041,http://127.0.0.1:3041', 3001), 3041);
    assert.equal(portOfUrl('https://app.example.com', 3001), 443);
    assert.equal(portOfUrl('http://app.example.com', 3001), 80);
  });
  it('falls back when there is nothing usable', () => {
    assert.equal(portOfUrl(undefined, 3001), 3001);
    assert.equal(portOfUrl('not an address', 3001), 3001);
  });
});

describe('databases', () => {
  it('start with the right compose profile and wait for health', () => {
    assert.deepEqual(composeUpArgs('postgres'), ['compose', 'up', '-d', '--wait', 'postgres']);
    assert.deepEqual(composeUpArgs('mysql'), ['compose', '--profile', 'mysql', 'up', '-d', '--wait', 'mysql']);
    assert.deepEqual(composeUpArgs('mssql'), ['compose', '--profile', 'mssql', 'up', '-d', '--wait', 'mssql']);
  });
  it('set the type, port and user for the others, and nothing for PostgreSQL', () => {
    assert.deepEqual(databaseValues('postgres'), {});
    assert.deepEqual(databaseValues('postgres', true), { DB_READ_REPLICAS: '127.0.0.1:55441' });
    assert.equal(databaseValues('mysql', true).DB_READ_REPLICAS, '127.0.0.1:33071');
    assert.equal(databaseValues('mssql', true).DB_READ_REPLICAS, undefined);
    assert.equal(databaseValues('mysql').DB_READ_REPLICAS, undefined);
    assert.equal(databaseValues('mysql').DB_TYPE, 'mysql');
    assert.equal(databaseValues('mysql').DB_PORT, '33070');
    assert.equal(databaseValues('mysql').DB_USERNAME, 'app');
    assert.equal(databaseValues('mssql').DB_PORT, '14340');
    assert.equal(databaseValues('mssql').DB_USERNAME, 'sa');
  });
  it('give a copy, so a caller cannot change the table', () => {
    databaseValues('mysql').DB_PORT = '1';
    assert.equal(databaseValues('mysql').DB_PORT, '33070');
  });
});

describe('explainFailure', () => {
  it('names the likely cause', () => {
    assert.match(explainFailure('Error: connect ECONNREFUSED 127.0.0.1:55440'), /did not answer/);
    assert.match(explainFailure('password authentication failed for user "app"'), /user or password/);
    assert.match(explainFailure('SEED_ADMIN_PASSWORD must contain a symbol'), /password rules/);
    assert.match(explainFailure('listen EADDRINUSE :::3000'), /port is already in use/i);
  });
  it('says nothing when it does not know', () => {
    assert.equal(explainFailure('something odd'), undefined);
  });
});

describe('tailLines', () => {
  it('keeps the last non-empty lines', () => {
    assert.deepEqual(tailLines('a\n\nb\r\nc\n', 2), ['b', 'c']);
    assert.deepEqual(tailLines('', 5), []);
  });
});

describe('createLinePrefixer', () => {
  it('prefixes whole lines, also when a chunk ends in the middle of one', () => {
    const lines = [];
    const prefixer = createLinePrefixer('[api]', (text) => lines.push(text));
    prefixer.push('first\nsec');
    prefixer.push('ond\r\nthird');
    assert.deepEqual(lines, ['[api] first\n', '[api] second\n']);
    prefixer.flush();
    assert.deepEqual(lines, ['[api] first\n', '[api] second\n', '[api] third\n']);
  });
  it('writes nothing for an empty rest', () => {
    const lines = [];
    const prefixer = createLinePrefixer('[web]', (text) => lines.push(text));
    prefixer.push('done\n');
    prefixer.flush();
    assert.equal(lines.length, 1);
  });
});

describe('isPortOpen', () => {
  it('sees a listening port and a free one (local only, no network)', async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    assert.equal(await isPortOpen(port), true);
    await new Promise((resolve) => server.close(resolve));
    assert.equal(await isPortOpen(port), false);
  });
});

describe('formatDuration', () => {
  it('reads well', () => {
    assert.equal(formatDuration(42_000), '42s');
    assert.equal(formatDuration(185_000), '3m 05s');
  });
});
