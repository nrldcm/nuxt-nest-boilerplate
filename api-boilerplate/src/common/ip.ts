import { BlockList, isIP } from 'node:net';

const RESERVED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv6');
}

const MAPPED_IPV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** `::ffff:203.0.113.7` becomes `203.0.113.7`; anything else is returned unchanged. */
export function unmapIpv4(ip: string): string {
  return MAPPED_IPV4.exec(ip)?.[1] ?? ip;
}

/** A valid address outside every private, loopback, link-local, documentation and multicast range. */
export function isPublicIp(ip: string | null | undefined): ip is string {
  if (!ip) return false;
  const address = unmapIpv4(ip);
  const family = isIP(address);
  return family !== 0 && !RESERVED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** A valid address inside a private or reserved range (a LAN, loopback, CGNAT). */
export function isLocalNetworkIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const address = unmapIpv4(ip);
  const family = isIP(address);
  return family !== 0 && RESERVED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}
