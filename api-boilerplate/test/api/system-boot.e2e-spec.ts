import { DataSource } from 'typeorm';
import { applyBootConfig, bootState, resetBootStateForTests } from '../../dist/system/boot-config.js';
import { ConfigValueEntity } from '../../dist/system/entities/config-value.entity.js';
import { bearer, createTestApp, type TestApp } from '../app.js';
import { adminToken, userWithRole } from './helpers.js';

const SECRET = 'Boot-Secret-Token-value-1234567890-abcdef';

describe('boot-time configuration', () => {
  let t: TestApp;
  let operator: string;
  let dataSource: DataSource;
  const messages: string[] = [];
  const logger = { log: (m: string) => messages.push(m), warn: (m: string) => messages.push(m), error: (m: string) => messages.push(m) };
  const boot = (patch: NodeJS.ProcessEnv = {}) => {
    const target: NodeJS.ProcessEnv = { ...process.env, ...patch };
    return applyBootConfig(target, logger as never).then((state) => ({ state, target }));
  };

  beforeAll(async () => {
    t = await createTestApp();
    operator = (await userWithRole(t, await adminToken(t), 'developer')).token;
    dataSource = t.app.get(DataSource);
  });
  afterAll(async () => {
    await t.http().put('/api/v1/system/config').set(bearer(operator)).send({ reason: 'Cleaning up after the test run', changes: [{ key: 'LOGIN_LOCKOUT_MINUTES', value: null }, { key: 'METRICS_TOKEN', value: null }] });
    await t.close();
  });
  beforeEach(() => {
    resetBootStateForTests();
    messages.length = 0;
  });

  const change = (changes: { key: string; value: string | null }[]) => t.http().put('/api/v1/system/config').set(bearer(operator)).send({ reason: 'Preparing the boot test', changes });
  const insertRaw = (row: Partial<ConfigValueEntity>) => dataSource.getRepository(ConfigValueEntity).insert({ service: 'api', value: null, valueEnc: null, fingerprint: null, last4: null, version: 1, ...row } as ConfigValueEntity);
  const removeRaw = (key: string) => dataSource.getRepository(ConfigValueEntity).delete({ service: 'api', key });

  it('layers the stored overrides over the environment, secrets decrypted, and reports the version', async () => {
    const version = (await change([{ key: 'LOGIN_LOCKOUT_MINUTES', value: '44' }, { key: 'METRICS_TOKEN', value: SECRET }]).expect(200)).body.version;
    const { state, target } = await boot();
    expect(target.LOGIN_LOCKOUT_MINUTES).toBe('44');
    expect(target.METRICS_TOKEN).toBe(SECRET);
    expect(target.LOGIN_MAX_ATTEMPTS).toBe(process.env.LOGIN_MAX_ATTEMPTS);
    expect(state.safeMode).toEqual({ active: false, reason: null, keys: [] });
    expect(state.configVersion).toBe(version);
    expect(bootState().applied.get('LOGIN_LOCKOUT_MINUTES')).toBe('44');
    expect(messages.join('\n')).not.toContain(SECRET);
    expect(process.env.LOGIN_LOCKOUT_MINUTES).not.toBe('44');
  });

  it('boots on the environment alone, in safe mode, when a stored value is invalid, naming the key but not the value', async () => {
    await insertRaw({ key: 'LOGIN_MAX_ATTEMPTS', value: 'not-a-number-xyz' });
    try {
      const { state, target } = await boot();
      expect(state.safeMode).toEqual({ active: true, reason: 'invalid', keys: ['LOGIN_MAX_ATTEMPTS'] });
      expect(target.LOGIN_MAX_ATTEMPTS).toBe(process.env.LOGIN_MAX_ATTEMPTS);
      expect(target.LOGIN_LOCKOUT_MINUTES).toBe(process.env.LOGIN_LOCKOUT_MINUTES);
      expect(state.configVersion).toBe(0);
      const logged = messages.join('\n');
      expect(logged).toContain('LOGIN_MAX_ATTEMPTS');
      expect(logged).not.toContain('not-a-number-xyz');
      const status = (await t.http().get('/api/v1/system/status').set(bearer(operator)).expect(200)).body;
      expect(status.safeMode).toEqual({ active: true, reason: 'invalid', keys: ['LOGIN_MAX_ATTEMPTS'] });
    } finally {
      await removeRaw('LOGIN_MAX_ATTEMPTS');
    }
  });

  it('treats a value that cannot be decrypted as unreadable', async () => {
    await insertRaw({ key: 'OTP_PEPPER', valueEnc: 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', fingerprint: 'abcd1234' });
    try {
      const { state } = await boot();
      expect(state.safeMode).toEqual({ active: true, reason: 'unreadable', keys: ['OTP_PEPPER'] });
    } finally {
      await removeRaw('OTP_PEPPER');
    }
  });

  it('ignores a stored value for a key that cannot be changed from the console', async () => {
    await insertRaw({ key: 'DB_HOST', value: 'evil.example.com' });
    await insertRaw({ key: 'NOT_A_KEY', value: 'x' });
    try {
      const { state, target } = await boot();
      expect(target.DB_HOST).toBe(process.env.DB_HOST);
      expect(target.NOT_A_KEY).toBeUndefined();
      expect(state.safeMode.active).toBe(false);
    } finally {
      await removeRaw('DB_HOST');
      await removeRaw('NOT_A_KEY');
    }
  });

  it('ignores every override when safe mode is requested', async () => {
    const { state, target } = await boot({ SYSTEM_CONFIG_SAFE_MODE: 'true' });
    expect(state.safeMode).toEqual({ active: true, reason: 'requested', keys: [] });
    expect(target.LOGIN_LOCKOUT_MINUTES).toBe(process.env.LOGIN_LOCKOUT_MINUTES);
  });

  it('reads nothing when the console is off', async () => {
    const { state, target } = await boot({ SYSTEM_CONSOLE_ENABLED: 'false' });
    expect(state.safeMode.active).toBe(false);
    expect(target.LOGIN_LOCKOUT_MINUTES).toBe(process.env.LOGIN_LOCKOUT_MINUTES);
  });

  it('still boots when the database cannot be reached', async () => {
    const { state, target } = await boot({ DB_PORT: '1' });
    expect(state.safeMode.active).toBe(true);
    expect(target.LOGIN_LOCKOUT_MINUTES).toBe(process.env.LOGIN_LOCKOUT_MINUTES);
    expect(messages.join('\n')).toContain('booting on the environment alone');
  });
});
