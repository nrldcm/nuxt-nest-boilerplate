import { changePasswordSchema, loginSchema, mfaCodeSchema, refreshSchema } from './auth.schemas.js';

describe('loginSchema', () => {
  it('normalizes the email', () => {
    expect(loginSchema.parse({ email: ' Ana@Example.com ', password: 'x' })).toEqual({ email: 'ana@example.com', password: 'x' });
  });

  it('no longer takes the second factor at login', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x', mfaCode: '123456' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x', recoveryCode: 'abcd-1234' }).success).toBe(false);
  });

  it('bounds the password length to stop hashing DoS', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: '' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x'.repeat(1025) }).success).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x', role: 'admin' }).success).toBe(false);
  });
});

describe('refreshSchema', () => {
  it('requires a bounded token', () => {
    expect(refreshSchema.safeParse({ refreshToken: 'abc' }).success).toBe(true);
    expect(refreshSchema.safeParse({ refreshToken: '' }).success).toBe(false);
    expect(refreshSchema.safeParse({ refreshToken: 'x'.repeat(513) }).success).toBe(false);
  });
});

describe('changePasswordSchema', () => {
  it('enforces the password policy on the new password', () => {
    expect(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'weak' }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'Correct-Horse-9' }).success).toBe(true);
  });

  it('requires the new password to differ', () => {
    const result = changePasswordSchema.safeParse({ currentPassword: 'Correct-Horse-9', newPassword: 'Correct-Horse-9' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['newPassword']);
  });
});

describe('mfaCodeSchema', () => {
  it('requires exactly six digits', () => {
    expect(mfaCodeSchema.safeParse({ code: '000000' }).success).toBe(true);
    expect(mfaCodeSchema.safeParse({ code: '00000' }).success).toBe(false);
  });
});
