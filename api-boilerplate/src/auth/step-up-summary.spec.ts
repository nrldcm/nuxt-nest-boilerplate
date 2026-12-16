import { cleanSummary, MAX_SUMMARY } from './step-up-summary.js';

describe('cleanSummary', () => {
  it('keeps a plain sentence, with its pesos', () => {
    expect(cleanSummary('Send ₱1,500.00 to Maria Santos')).toBe('Send ₱1,500.00 to Maria Santos');
  });

  it('puts it on one line and drops control characters', () => {
    expect(cleanSummary('a\u0000b\r\nc d')).toBe('a b c d');
  });

  it('removes links and markup, so it cannot lead anywhere', () => {
    expect(cleanSummary('Verify at https://evil.example/now please')).toBe('Verify at please');
    expect(cleanSummary('go to www.evil.example')).toBe('go to');
    expect(cleanSummary('<b>Send</b> money to evil.com')).toBe('bSend/b money to');
    expect(cleanSummary('`rm` <script>')).toBe('rm script');
  });

  it('is cut at 120 characters, and empty or not text gives nothing', () => {
    expect(cleanSummary('x'.repeat(500))).toHaveLength(MAX_SUMMARY);
    expect(cleanSummary('   ')).toBeNull();
    expect(cleanSummary('<>')).toBeNull();
    expect(cleanSummary(42)).toBeNull();
    expect(cleanSummary(undefined)).toBeNull();
  });
});
