import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PasswordInput from '~/components/PasswordInput.vue'

describe('PasswordInput', () => {
  it('hides the password until asked, then shows and hides it again', async () => {
    const wrapper = await mountSuspended(PasswordInput, { props: { modelValue: 'Secret-1', autocomplete: 'current-password' } })
    const input = () => wrapper.find('input')
    const toggle = () => wrapper.find('button')
    expect(input().attributes()).toMatchObject({ type: 'password', autocomplete: 'current-password' })
    expect(toggle().attributes()).toMatchObject({ 'aria-label': 'Show password', 'aria-pressed': 'false' })
    await toggle().trigger('click')
    expect(input().attributes('type')).toBe('text')
    expect(toggle().attributes()).toMatchObject({ 'aria-label': 'Hide password', 'aria-pressed': 'true' })
    await toggle().trigger('click')
    expect(input().attributes('type')).toBe('password')
  })

  it('keeps the value two-way bound', async () => {
    const wrapper = await mountSuspended(PasswordInput, { props: { 'modelValue': '', 'onUpdate:modelValue': (value: string) => wrapper.setProps({ modelValue: value }) } })
    await wrapper.find('input').setValue('typed')
    expect(wrapper.props('modelValue')).toBe('typed')
  })
})

describe('PasswordInput for a new password', () => {
  const pasted = async (autocomplete: string) => {
    const wrapper = await mountSuspended(PasswordInput, { props: { modelValue: '', autocomplete } })
    const event = new Event('paste', { cancelable: true, bubbles: true })
    wrapper.find('input').element.dispatchEvent(event)
    await nextTick()
    return { prevented: event.defaultPrevented, text: wrapper.text() }
  }

  it('refuses pasting and says why', async () => {
    expect(await pasted('new-password')).toEqual({ prevented: true, text: 'Type your password. Pasting is turned off here.' })
  })

  it('still allows pasting when signing in', async () => {
    expect(await pasted('current-password')).toEqual({ prevented: false, text: '' })
  })

  it('never lets a password be copied out', async () => {
    const wrapper = await mountSuspended(PasswordInput, { props: { modelValue: 'Secret-1', autocomplete: 'current-password' } })
    const event = new Event('copy', { cancelable: true, bubbles: true })
    wrapper.find('input').element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
