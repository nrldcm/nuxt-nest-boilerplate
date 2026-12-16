import type { EntityManager } from 'typeorm';
import type { ReadReplica } from './read-replica.js';

/** A ReadReplica for unit tests: no replica, every read runs on the given manager-like object. */
export function primaryReadReplica(manager: { getRepository: unknown }): ReadReplica {
  return { enabled: false, run: <T>(work: (m: EntityManager) => Promise<T>) => work(manager as EntityManager) } as unknown as ReadReplica;
}
