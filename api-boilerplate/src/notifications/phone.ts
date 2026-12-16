/** Calling code (without +) to ISO country codes. Longest prefix wins; +1 is shared by the NANP countries. */
const DIAL_CODES: Record<string, readonly string[]> = {
  '1': ['US', 'CA'],
  '7': ['RU', 'KZ'],
  '20': ['EG'],
  '27': ['ZA'],
  '30': ['GR'],
  '31': ['NL'],
  '32': ['BE'],
  '33': ['FR'],
  '34': ['ES'],
  '39': ['IT'],
  '41': ['CH'],
  '43': ['AT'],
  '44': ['GB'],
  '45': ['DK'],
  '46': ['SE'],
  '47': ['NO'],
  '48': ['PL'],
  '49': ['DE'],
  '52': ['MX'],
  '54': ['AR'],
  '55': ['BR'],
  '56': ['CL'],
  '57': ['CO'],
  '60': ['MY'],
  '61': ['AU'],
  '62': ['ID'],
  '63': ['PH'],
  '64': ['NZ'],
  '65': ['SG'],
  '66': ['TH'],
  '81': ['JP'],
  '82': ['KR'],
  '84': ['VN'],
  '86': ['CN'],
  '90': ['TR'],
  '91': ['IN'],
  '92': ['PK'],
  '94': ['LK'],
  '353': ['IE'],
  '351': ['PT'],
  '852': ['HK'],
  '853': ['MO'],
  '880': ['BD'],
  '886': ['TW'],
  '960': ['MV'],
  '971': ['AE'],
  '966': ['SA'],
  '972': ['IL'],
};

const E164 = /^\+[1-9]\d{6,14}$/;

/** Normalizes user input to E.164 (`+639171234567`), or null when it can't be one. Local PH numbers (09…) are accepted. */
export function normalizePhone(input: string): string | null {
  const compact = input.trim().replace(/[\s().-]/g, '');
  const candidate = /^09\d{9}$/.test(compact) ? `+63${compact.slice(1)}` : compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
  return E164.test(candidate) ? candidate : null;
}

export function countriesOf(phone: string): readonly string[] {
  const digits = phone.slice(1);
  for (const length of [3, 2, 1]) {
    const match = DIAL_CODES[digits.slice(0, length)];
    if (match) return match;
  }
  return [];
}

export function isSmsAllowed(phone: string, allowed: readonly string[]): boolean {
  return countriesOf(phone).some((country) => allowed.includes(country));
}

export const isPhilippineNumber = (phone: string): boolean => phone.startsWith('+63');

export function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}•••••${phone.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}
