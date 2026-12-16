import { env } from '../config/env.js';

export const webUrl = (path: string): string => `${env().WEB_BASE_URL.replace(/\/+$/, '')}${path}`;
