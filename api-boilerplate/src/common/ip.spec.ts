import { isLocalNetworkIp, isPublicIp, unmapIpv4 } from './ip.js';

describe('ip classification', () => {
  it.each(['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '127.0.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd12:3456::1', '::ffff:192.168.0.5', '0.0.0.0'])(
    'treats %s as the local network',
    (ip) => {
      expect(isLocalNetworkIp(ip)).toBe(true);
      expect(isPublicIp(ip)).toBe(false);
    },
  );

  it.each(['8.8.8.8', '203.0.114.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('treats %s as public', (ip) => {
    expect(isPublicIp(ip)).toBe(true);
    expect(isLocalNetworkIp(ip)).toBe(false);
  });

  it.each([null, undefined, '', 'not-an-ip', '999.1.1.1'])('treats %j as neither', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
    expect(isLocalNetworkIp(ip)).toBe(false);
  });

  it('unwraps IPv4-mapped addresses only', () => {
    expect(unmapIpv4('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(unmapIpv4('2001:db8::1')).toBe('2001:db8::1');
  });
});
