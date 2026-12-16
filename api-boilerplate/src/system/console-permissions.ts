import { z } from 'zod';

const CONSOLE_ONLY = new Set(['system:config:read', 'system:config:write', 'system:restart']);

const consoleEnabled = (): boolean => z.stringbool().safeParse(process.env.SYSTEM_CONSOLE_ENABLED).data ?? false;

/** The console permissions are not listed while the console is off; the wildcards that cover them stay. */
export function isPermissionVisible(code: string, enabled: boolean = consoleEnabled()): boolean {
  return enabled || !CONSOLE_ONLY.has(code);
}
