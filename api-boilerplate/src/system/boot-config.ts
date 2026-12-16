import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { loadEnv } from '../config/env.js';
import { typeOrmOptions } from '../database/typeorm-options.js';
import { captureRealEnv, validateApiEnvironment } from './config-env.js';
import { ConfigCrypto } from './config-crypto.js';
import { CONFIG_REGISTRY, isSecretKey, registryFor } from './config-registry.js';
import { readStoredOverrides } from './stored-config.js';

export type SafeModeReason = 'requested' | 'invalid' | 'unreadable';

export interface SafeMode {
  active: boolean;
  reason: SafeModeReason | null;
  /** Keys that made the stored configuration unusable. Never their values. */
  keys: string[];
}

export interface BootState {
  safeMode: SafeMode;
  /** Highest applied config version the process booted with; 0 when no override was applied. */
  configVersion: number;
  /** The overrides this process runs with. */
  applied: ReadonlyMap<string, string>;
}

const INACTIVE: SafeMode = { active: false, reason: null, keys: [] };
let state: BootState = { safeMode: INACTIVE, configVersion: 0, applied: new Map() };

export const bootState = (): BootState => state;
export const resetBootStateForTests = (): void => {
  state = { safeMode: INACTIVE, configVersion: 0, applied: new Map() };
};

export const API_SECRET_KEYS: ReadonlySet<string> = new Set(CONFIG_REGISTRY.filter((definition) => definition.service === 'api' && isSecretKey(definition)).map((definition) => definition.key));
const EDITABLE_API_KEYS: ReadonlySet<string> = new Set(registryFor('api').filter((definition) => !definition.bootstrap).map((definition) => definition.key));

/**
 * Layers the stored overrides over the real environment, before the application module loads. Whatever
 * goes wrong, the process still boots on the real environment alone and reports why.
 */
export async function applyBootConfig(target: NodeJS.ProcessEnv = process.env, logger = new Logger('SystemConfig')): Promise<BootState> {
  captureRealEnv(target);
  const config = loadEnv(target);
  if (!config.SYSTEM_CONSOLE_ENABLED) return state;
  if (config.SYSTEM_CONFIG_SAFE_MODE) {
    logger.warn('Safe mode: stored configuration overrides are ignored (SYSTEM_CONFIG_SAFE_MODE=true)');
    return (state = { ...state, safeMode: { active: true, reason: 'requested', keys: [] } });
  }
  const dataSource = new DataSource(typeOrmOptions(config, { primaryOnly: true }));
  try {
    await dataSource.initialize();
    const runner = dataSource.createQueryRunner();
    const hasTable = await runner.hasTable('config_values').finally(() => runner.release());
    if (!hasTable) return state;
    const crypto = new ConfigCrypto(config.CONFIG_MASTER_KEY!);
    const stored = await readStoredOverrides(dataSource, 'api', crypto);
    const editable = new Map([...stored.values].filter(([key]) => EDITABLE_API_KEYS.has(key)));
    const candidate = { ...target, ...Object.fromEntries(editable) };
    const violations = stored.unreadable.length > 0 ? stored.unreadable.map((key) => ({ key, message: 'cannot be decrypted' })) : validateApiEnvironment(candidate, API_SECRET_KEYS);
    if (violations.length > 0) {
      const keys = [...new Set(violations.map((violation) => violation.key).filter(Boolean))];
      logger.error(`Safe mode: the stored configuration is invalid and was ignored. Keys: ${keys.join(', ') || 'unknown'}`);
      for (const violation of violations) logger.error(`  ${violation.key}: ${violation.message}`);
      return (state = { ...state, safeMode: { active: true, reason: stored.unreadable.length > 0 ? 'unreadable' : 'invalid', keys } });
    }
    for (const [key, value] of editable) target[key] = value;
    const version = Math.max(0, ...stored.rows.filter((row) => editable.has(row.key)).map((row) => row.version));
    logger.log(`Applied ${editable.size} stored configuration override(s) (version ${version})`);
    return (state = { safeMode: INACTIVE, configVersion: version, applied: editable });
  } catch (error) {
    logger.error(`Stored configuration could not be read; booting on the environment alone: ${error instanceof Error ? error.message : 'unknown error'}`);
    return (state = { ...state, safeMode: { active: true, reason: 'unreadable', keys: [] } });
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}
