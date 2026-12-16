import { z } from 'zod';

export interface ReplicaEndpoint {
  host: string;
  port: number;
}

const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*$/;
const IPV6 = /^\[([0-9A-Fa-f:.]+)\]$/;

/** Parses `host:port` where host is a hostname, an IPv4 address or a bracketed IPv6 address. */
export function parseReplicaEndpoint(value: string): ReplicaEndpoint | undefined {
  const separator = value.lastIndexOf(':');
  if (separator <= 0) return undefined;
  const rawHost = value.slice(0, separator);
  const rawPort = value.slice(separator + 1);
  if (!/^\d{1,5}$/.test(rawPort)) return undefined;
  const port = Number(rawPort);
  if (port < 1 || port > 65535) return undefined;
  const ipv6 = IPV6.exec(rawHost);
  if (ipv6) return { host: ipv6[1]!, port };
  return HOSTNAME.test(rawHost) ? { host: rawHost, port } : undefined;
}

export const replicaEnvShape = {
  DB_READ_REPLICAS: z
    .string()
    .default('')
    .transform((value, ctx): ReplicaEndpoint[] => {
      const endpoints: ReplicaEndpoint[] = [];
      for (const part of value.split(',').map((v) => v.trim()).filter(Boolean)) {
        const endpoint = parseReplicaEndpoint(part);
        if (!endpoint) {
          ctx.addIssue({ code: 'custom', message: `"${part}" is not a valid host:port` });
          return z.NEVER;
        }
        endpoints.push(endpoint);
      }
      const unique = new Set(endpoints.map((e) => `${e.host}:${e.port}`));
      if (unique.size !== endpoints.length) {
        ctx.addIssue({ code: 'custom', message: 'duplicate replica endpoints' });
        return z.NEVER;
      }
      return endpoints;
    }),
  DB_REPLICA_USERNAME: z.string().min(1).optional(),
  DB_REPLICA_PASSWORD: z.string().min(1).optional(),
  DB_REPLICA_POOL_SIZE: z.coerce.number().int().min(1).max(200).optional(),
};
