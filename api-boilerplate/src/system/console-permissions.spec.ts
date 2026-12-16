import { PERMISSION_CODES } from '../access-control/permissions.js';
import { isPermissionVisible } from './console-permissions.js';

describe('isPermissionVisible', () => {
  it('hides the console permissions while the console is off', () => {
    const visible = PERMISSION_CODES.filter((code) => isPermissionVisible(code, false));
    expect(visible).not.toEqual(expect.arrayContaining(['system:config:read']));
    for (const code of ['system:config:read', 'system:config:write', 'system:restart']) expect(visible).not.toContain(code);
    for (const code of ['system:schedule', 'system:*', '*', 'users:read']) expect(visible).toContain(code);
  });

  it('lists everything when it is on', () => {
    expect(PERMISSION_CODES.filter((code) => isPermissionVisible(code, true))).toEqual([...PERMISSION_CODES]);
  });
});
