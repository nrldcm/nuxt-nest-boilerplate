// `node --test scripts/test/`: the read-only copy, with a pretend docker.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ensureReplica } from '../lib/replica.mjs';
import { DATABASES, replicaProblem, replicaRepairCommands, replicaVolumeToRemove } from '../lib/setup-lib.mjs';

const MYSQL_OK = 'Replica_IO_Running: Yes\nReplica_SQL_Running: Yes\nLast_IO_Error: \nLast_SQL_Error: \nSeconds_Behind_Source: 90000\n';
const MOUNTS = JSON.stringify([
  { Type: 'bind', Destination: '/replica-entrypoint.sh' },
  { Type: 'volume', Name: 'api-boilerplate_pgreplicadata', Destination: '/var/lib/postgresql' },
]);

/** A docker that answers the state question, as PostgreSQL does (`reserved|true`), with `states` in turn (the last one repeats). */
function pretendDocker(states, mounts = MOUNTS) {
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'inspect') return { code: 0, output: mounts };
    if (args[0] === 'exec' && args.join(' ').includes('SELECT wal_status')) return { code: 0, output: states.length > 1 ? states.shift() : states[0] };
    return { code: 0, output: '' };
  };
  return { calls, run };
}

describe('replicaProblem', () => {
  it('accepts a copy that follows, also when it is far behind', () => {
    assert.equal(replicaProblem('postgres', 'reserved|true\n'), undefined);
    assert.equal(replicaProblem('mysql', MYSQL_OK), undefined);
  });

  it('names what is wrong', () => {
    assert.match(replicaProblem('postgres', 'lost|false\n'), /can never catch up/);
    assert.match(replicaProblem('postgres', ''), /no replication slot/);
    assert.match(replicaProblem('postgres', 'reserved|false\n'), /not connected/);
    assert.match(replicaProblem('mysql', ''), /not set up/);
    assert.match(replicaProblem('mysql', MYSQL_OK.replace('SQL_Running: Yes', 'SQL_Running: No').replace('Last_SQL_Error: ', 'Last_SQL_Error: duplicate key')), /duplicate key/);
  });
});

describe('what may be removed', () => {
  it('only a volume of the copy, mounted at its data folder', () => {
    assert.equal(replicaVolumeToRemove(MOUNTS, '/var/lib/postgresql'), 'api-boilerplate_pgreplicadata');
    assert.equal(replicaVolumeToRemove(MOUNTS.replace('pgreplicadata', 'pgdata'), '/var/lib/postgresql'), undefined);
    assert.equal(replicaVolumeToRemove(MOUNTS, '/somewhere/else'), undefined);
    assert.equal(replicaVolumeToRemove('not json', '/var/lib/postgresql'), undefined);
  });

  it('never the container of a main database', () => {
    for (const db of ['postgres', 'mysql']) {
      for (const command of replicaRepairCommands(db, 'x_replicadata')) {
        if (command[0] === 'rm' || command[0] === 'volume') assert.ok(!command.includes(DATABASES[db].primaryContainer), command.join(' '));
      }
    }
    assert.deepEqual(replicaRepairCommands('mssql', 'x'), []);
  });
});

describe('ensureReplica', () => {
  it('leaves a good copy alone, and gives a slow one time to connect', async () => {
    const docker = pretendDocker(['reserved|false', 'reserved|false', 'reserved|true']);
    assert.deepEqual(await ensureReplica('postgres', docker.run, undefined, 0), { ok: true, repaired: false });
    assert.ok(!docker.calls.some((call) => /^rm |^volume rm/.test(call)));
  });

  it('makes a new copy when the old one can never catch up', async () => {
    const docker = pretendDocker([...Array(10).fill('lost|false'), 'reserved|true']);
    assert.deepEqual(await ensureReplica('postgres', docker.run, undefined, 0), { ok: true, repaired: true });
    assert.ok(docker.calls.includes('rm -f -v api-boilerplate-postgres-replica'));
    assert.ok(docker.calls.includes('volume rm api-boilerplate_pgreplicadata'));
    assert.equal(docker.calls.filter((call) => call.includes('up -d --wait')).length, 2);
  });

  it('removes nothing when the volume is not clearly the one of the copy', async () => {
    const docker = pretendDocker(['lost|false'], MOUNTS.replace('pgreplicadata', 'pgdata'));
    const result = await ensureReplica('postgres', docker.run, undefined, 0);
    assert.equal(result.ok, false);
    assert.ok(!docker.calls.some((call) => /^rm |^volume rm/.test(call)));
  });
});
