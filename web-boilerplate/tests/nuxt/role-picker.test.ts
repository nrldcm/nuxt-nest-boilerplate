import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Me } from '#shared/types/api'
import { RpcError } from '~/utils/rpc-error'
import UserCreateModal from '~/components/UserCreateModal.vue'

const call = vi.hoisted(() => vi.fn())

mockNuxtImport('useRpc', () => () => ({ call }))

function signIn(codes: string[]) {
  useState<Me | null>('me').value = {
    grants: codes.map(permission => ({ permission, fields: null, condition: null })),
    roles: [], level: 10, isSuperAdmin: false, mfaEnabled: false, mfaVerified: false
  } as unknown as Me
}

function lastDialogText() {
  return [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? ''
}

async function openModal() {
  const wrapper = await mountSuspended(UserCreateModal, { props: { open: false } })
  await wrapper.setProps({ open: true })
  await new Promise(resolve => setTimeout(resolve, 20))
  return wrapper
}

describe('role picker in the create-user modal', () => {
  beforeEach(() => {
    call.mockReset()
    call.mockResolvedValue([{ id: '1', name: 'viewer', description: null, level: 10 }])
  })

  it('loads assignable roles for users:create, without roles:read', async () => {
    signIn(['users:create'])
    await openModal()
    expect(call).toHaveBeenCalledWith('users.assignableRoles')
    expect(call).not.toHaveBeenCalledWith('roles.list')
  })

  it('loads assignable roles for users:assign-roles', async () => {
    signIn(['users:assign-roles'])
    await openModal()
    expect(call).toHaveBeenCalledWith('users.assignableRoles')
  })

  it('does not ask for roles when the user holds neither permission, even with roles:read', async () => {
    signIn(['users:read', 'roles:read'])
    await openModal()
    expect(call).not.toHaveBeenCalled()
  })

  it('shows the picker when roles load, and hides it without an error after a 403', async () => {
    signIn(['users:create'])
    const wrapper = await openModal()
    expect(lastDialogText()).toContain('Defaults to the user role')
    wrapper.unmount()

    call.mockRejectedValue(new RpcError(403, 'Forbidden', { errorCode: 'forbidden' }))
    signIn(['users:create'])
    const denied = await openModal()
    expect(lastDialogText()).toContain('Create user')
    expect(lastDialogText()).not.toContain('Defaults to the user role')
    expect(lastDialogText()).not.toContain('Forbidden')
    denied.unmount()
  })
})
