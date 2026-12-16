import { beforeEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useState } from '#imports'
import { useCan, usePermissions } from '~/composables/useAuth'
import type { Me } from '#shared/types/api'

function signIn(permissions: string[]) {
  useState<Me | null>('me').value = {
    id: 'u1', email: 'a@b.co', firstName: 'A', lastName: 'B', department: null, status: 'active',
    roles: [], level: 100, isSuperAdmin: false, mfaEnabled: false, mfaVerified: false, emailVerified: true, phone: null,
    grants: permissions.map(permission => ({ permission, role: 'test', condition: null, fields: null }))
  }
}

describe('permission composables', () => {
  beforeEach(() => {
    useState<Me | null>('me').value = null
  })

  it('denies everything when signed out', () => {
    const { can, canAny } = usePermissions()
    expect(can('users:read')).toBe(false)
    expect(canAny(['users:read', 'roles:read'])).toBe(false)
  })

  it('useCan follows the signed-in grants reactively', () => {
    const canCreate = useCan('users:create')
    expect(canCreate.value).toBe(false)
    signIn(['users:create'])
    expect(canCreate.value).toBe(true)
    signIn(['users:read'])
    expect(canCreate.value).toBe(false)
  })

  it('supports wildcard grants and getters', () => {
    signIn(['users:*'])
    const code = ref('users:delete')
    const can = useCan(code)
    expect(can.value).toBe(true)
    code.value = 'roles:read'
    expect(can.value).toBe(false)
    signIn(['*'])
    expect(can.value).toBe(true)
  })

  it('canAll requires every permission', () => {
    signIn(['users:read', 'roles:read'])
    const { canAll } = usePermissions()
    expect(canAll(['users:read', 'roles:read'])).toBe(true)
    expect(canAll(['users:read', 'roles:delete'])).toBe(false)
  })
})
