import type { DataSource, EntityManager } from 'typeorm';
import type { ConfigCrypto } from './config-crypto.js';
import { ConfigValueEntity } from './entities/config-value.entity.js';
import type { ConfigTarget } from './entities/config-version.entity.js';

export interface StoredOverrides {
  /** Plain values, secrets decrypted. Held in memory only, never returned by an API. */
  values: Map<string, string>;
  rows: ConfigValueEntity[];
  /** Keys whose stored value could not be read, for example after CONFIG_MASTER_KEY changed. */
  unreadable: string[];
}

export const sealAad = (service: ConfigTarget, key: string): string => `${service}:${key}`;
export const snapshotAad = (service: ConfigTarget, version: number): string => `snapshot:${service}:${version}`;

export async function readStoredOverrides(source: DataSource | EntityManager, service: ConfigTarget, crypto: ConfigCrypto): Promise<StoredOverrides> {
  const rows = await source.getRepository(ConfigValueEntity).find({ where: { service } });
  const values = new Map<string, string>();
  const unreadable: string[] = [];
  for (const row of rows) {
    try {
      const value = row.valueEnc ? crypto.open(row.valueEnc, sealAad(service, row.key)) : row.value;
      if (value === null || value === undefined) continue;
      values.set(row.key, value);
    } catch {
      unreadable.push(row.key);
    }
  }
  return { values, rows, unreadable };
}
