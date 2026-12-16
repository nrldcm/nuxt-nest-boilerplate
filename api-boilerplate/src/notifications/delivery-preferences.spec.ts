import { DEFAULT_CHANNELS, effectivePreferences, resolveChannels } from './delivery-preferences.js';

const org = { inApp: true, email: true, sms: true };

describe('effectivePreferences', () => {
  it('uses the defaults when nothing is saved', () => {
    expect(effectivePreferences(null, { allowUserOptOut: true })).toEqual(DEFAULT_CHANNELS);
  });

  it('applies the saved choice per category and channel', () => {
    const result = effectivePreferences({ security: { sms: true }, system: { inApp: false } }, { allowUserOptOut: true });
    expect(result.security).toEqual({ inApp: true, email: true, sms: true });
    expect(result.system.inApp).toBe(false);
    expect(result.account).toEqual(DEFAULT_CHANNELS.account);
  });

  it('ignores saved choices when the organization forbids opting out', () => {
    expect(effectivePreferences({ security: { email: false } }, { allowUserOptOut: false })).toEqual(DEFAULT_CHANNELS);
  });

  it('does not mutate the defaults', () => {
    effectivePreferences({ security: { sms: true } }, { allowUserOptOut: true });
    expect(DEFAULT_CHANNELS.security.sms).toBe(false);
  });
});

describe('resolveChannels', () => {
  const prefs = effectivePreferences({ security: { inApp: false, email: false } }, { allowUserOptOut: true });

  it('always keeps in-app on for critical notifications', () => {
    expect(resolveChannels('security', 'critical', prefs, { ...org, inApp: false }).inApp).toBe(true);
  });

  it('lets a user turn in-app off for lower severities', () => {
    expect(resolveChannels('security', 'warning', prefs, org).inApp).toBe(false);
  });

  it('caps channels by the organization switches', () => {
    const wanted = effectivePreferences({ security: { sms: true } }, { allowUserOptOut: true });
    expect(resolveChannels('security', 'info', wanted, { inApp: true, email: false, sms: false })).toEqual({ inApp: true, email: false, sms: false });
    expect(resolveChannels('security', 'info', wanted, org)).toEqual({ inApp: true, email: true, sms: true });
  });
});
