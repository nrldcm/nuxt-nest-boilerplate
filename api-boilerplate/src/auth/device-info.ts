import { currentRequest } from '../common/request-context.js';
import type { DeviceInfo } from './identity-ports.js';

export function deviceInfo(deviceId: string | undefined): DeviceInfo {
  const request = currentRequest();
  return {
    deviceId: deviceId && deviceId.length <= 128 ? deviceId : null,
    ip: request?.ip ?? null,
    userAgent: request?.userAgent ?? null,
  };
}
