// Starts the read-only copy of the local database and makes sure it really follows the main one. Docker can call a copy
// healthy while it never receives a change again, for example when it was switched off for very long. Such a copy is thrown
// away and made again. Only the copy is ever removed: its container and its own volume, never those of the main database.
import { setTimeout as wait } from 'node:timers/promises';
import { DATABASES, replicaCommands, replicaProblem, replicaRepairCommands, replicaStateCommand, replicaVolumeToRemove } from './setup-lib.mjs';

const CHECKS = 10;
const CHECK_EVERY_MS = 3000;

/**
 * `run(args)` runs docker with these arguments and resolves with { code, output }. `say(text)` shows progress.
 * Resolves with { ok: true, repaired } or { ok: false, reason, output }.
 */
export async function ensureReplica(db, run, say = () => undefined, checkEveryMs = CHECK_EVERY_MS) {
  const start = async () => {
    for (const command of replicaCommands(db)) {
      const result = await run(command);
      if (result.code !== 0) return result;
    }
    return undefined;
  };
  // Right after a start the copy needs a moment to connect, so one bad answer means nothing yet.
  const problem = async () => {
    let reason;
    for (let i = 0; i < CHECKS; i++) {
      if (i > 0) await wait(checkEveryMs);
      const state = await run(replicaStateCommand(db));
      reason = state.code === 0 ? replicaProblem(db, state.output) : 'its state could not be read';
      if (!reason) return undefined;
    }
    return reason;
  };

  const failed = await start();
  const reason = failed ? 'it did not start' : await problem();
  if (!reason) return { ok: true, repaired: false };

  say('the copy stopped following the main database, making a new one ... ');
  const { replica } = DATABASES[db];
  const mounts = await run(['inspect', '-f', '{{json .Mounts}}', replica.container]);
  const volume = mounts.code === 0 ? replicaVolumeToRemove(mounts.output, replica.dataPath) : undefined;
  if (!volume) return { ok: false, reason, output: failed?.output ?? mounts.output };
  for (const command of replicaRepairCommands(db, volume)) {
    const result = await run(command);
    if (result.code !== 0) return { ok: false, reason, output: result.output };
  }
  const again = await start();
  if (again) return { ok: false, reason: 'the new copy did not start', output: again.output };
  const still = await problem();
  return still ? { ok: false, reason: still, output: '' } : { ok: true, repaired: true };
}
