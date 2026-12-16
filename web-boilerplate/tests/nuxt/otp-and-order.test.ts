import type { MfaMethod } from '#shared/types/identity-spec'
import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OtpInput from '~/components/OtpInput.vue'
import MethodOrderEditor from '~/components/MethodOrderEditor.vue'
import PasswordStrength from '~/components/PasswordStrength.vue'

function lastEmitted<T>(wrapper: { emitted: (name: string) => unknown[][] | undefined }, name: string): T {
  return wrapper.emitted(name)!.at(-1)![0] as T
}

describe('OtpInput', () => {
  it('renders six labelled boxes with the browser one-time-code hint on the first', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '' } })
    const inputs = wrapper.findAll('input')
    expect(inputs).toHaveLength(6)
    expect(inputs[0]!.attributes('autocomplete')).toBe('one-time-code')
    expect(inputs[1]!.attributes('autocomplete')).toBe('off')
    expect(inputs.every(input => input.attributes('inputmode') === 'numeric')).toBe(true)
    expect(inputs[2]!.attributes('aria-label')).toBe('Verification code, digit 3 of 6')
    expect(wrapper.find('[role="group"]').attributes('aria-label')).toBe('Verification code')
  })

  it('accepts a digit and ignores letters', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '' } })
    await wrapper.findAll('input')[0]!.setValue('7')
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('7')
    await wrapper.findAll('input')[1]!.setValue('x')
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('7')
  })

  it('spreads a pasted code across the boxes and completes', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '' } })
    await wrapper.findAll('input')[0]!.trigger('paste', { clipboardData: { getData: () => ' 12-34 56 ' } })
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('123456')
    expect(lastEmitted<string>(wrapper, 'complete')).toBe('123456')
  })

  it('handles a whole code arriving in the first box (SMS autofill)', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '' } })
    await wrapper.findAll('input')[0]!.setValue('654321')
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('654321')
    expect(lastEmitted<string>(wrapper, 'complete')).toBe('654321')
  })

  it('never emits more digits than boxes', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '' } })
    await wrapper.findAll('input')[0]!.trigger('paste', { clipboardData: { getData: () => '123456789' } })
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('123456')
  })

  it('shows the current value and removes a digit with Backspace', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '123' } })
    const inputs = wrapper.findAll('input')
    expect(inputs.map(input => (input.element as HTMLInputElement).value)).toEqual(['1', '2', '3', '', '', ''])
    await inputs[2]!.trigger('keydown', { key: 'Backspace' })
    expect(lastEmitted<string>(wrapper, 'update:modelValue')).toBe('12')
  })

  it('marks itself invalid and can be disabled', async () => {
    const wrapper = await mountSuspended(OtpInput, { props: { modelValue: '', invalid: true, disabled: true } })
    const first = wrapper.find('input')
    expect(first.attributes('aria-invalid')).toBe('true')
    expect(first.attributes('disabled')).toBeDefined()
  })
})

describe('MethodOrderEditor', () => {
  const props = { label: 'Signing in', candidates: ['sms', 'email', 'totp', 'backup'] as const }

  async function mountEditor(extra: Record<string, unknown>) {
    const wrapper = await mountSuspended(MethodOrderEditor, {
      props: { ...props, ...extra, 'onUpdate:modelValue': (value: MfaMethod[]) => wrapper.setProps({ modelValue: value }) }
    })
    return wrapper
  }

  function names(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
    return wrapper.findAll('li[data-method]').map((li: { attributes: (name: string) => string | undefined }) => li.attributes('data-method'))
  }

  it('lists methods in order, with friendly names, and the first is the default', async () => {
    const wrapper = await mountEditor({ modelValue: ['email', 'sms'] })
    expect(names(wrapper)).toEqual(['email', 'sms'])
    expect(wrapper.text()).toContain('SMS')
    expect(wrapper.text()).toContain('Tried first')
    expect(wrapper.text()).toContain('Add Authenticator')
    expect(wrapper.text()).not.toContain('Add Email')
  })

  it('moves a method down and up with the buttons', async () => {
    const wrapper = await mountEditor({ modelValue: ['sms', 'email', 'totp'] })
    await wrapper.find('button[aria-label="Move SMS down"]').trigger('click')
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['email', 'sms', 'totp'])
    await wrapper.find('button[aria-label="Move Authenticator up"]').trigger('click')
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['email', 'totp', 'sms'])
  })

  it('cannot move the first up or the last down', async () => {
    const wrapper = await mountEditor({ modelValue: ['sms', 'email'] })
    expect(wrapper.find('button[aria-label="Move SMS up"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('button[aria-label="Move Email down"]').attributes('disabled')).toBeDefined()
  })

  it('reorders with the arrow keys on the handle', async () => {
    const wrapper = await mountEditor({ modelValue: ['sms', 'email', 'totp'] })
    const handle = wrapper.find('li[data-method="email"] [data-handle]')
    expect(handle.attributes('aria-label')).toContain('position 2 of 3')
    await handle.trigger('keydown', { key: 'ArrowUp' })
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['email', 'sms', 'totp'])
    await wrapper.find('li[data-method="sms"] [data-handle]').trigger('keydown', { key: 'ArrowDown' })
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['email', 'totp', 'sms'])
  })

  it('reorders by drag and drop', async () => {
    const wrapper = await mountEditor({ modelValue: ['sms', 'email', 'totp'] })
    const rows = wrapper.findAll('li[data-method]')
    await rows[0]!.trigger('dragstart')
    await rows[2]!.trigger('dragover')
    await rows[2]!.trigger('drop')
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['email', 'totp', 'sms'])
  })

  it('adds and removes methods', async () => {
    const wrapper = await mountEditor({ modelValue: ['sms'] })
    await wrapper.findAll('button').find(button => button.text() === 'Add Backup codes')!.trigger('click')
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['sms', 'backup'])
    await wrapper.find('button[aria-label="Remove SMS"]').trigger('click')
    expect(lastEmitted<string[]>(wrapper, 'update:modelValue')).toEqual(['backup'])
  })

  it('explains an empty order, and locks everything when disabled', async () => {
    const wrapper = await mountEditor({ modelValue: [], disabled: true })
    expect(wrapper.text()).toContain('Nothing chosen yet')
    expect(wrapper.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
  })

  it('only offers the candidates it was given', async () => {
    const wrapper = await mountSuspended(MethodOrderEditor, { props: { label: 'x', candidates: ['email'], modelValue: [] } })
    expect(wrapper.findAll('button').map(button => button.text())).toEqual(['Add Email'])
  })
})

describe('PasswordStrength', () => {
  it('mirrors the API rules and exposes the score to assistive tech', async () => {
    const weak = await mountSuspended(PasswordStrength, { props: { password: 'abc' } })
    expect(weak.find('[role="meter"]').attributes('aria-valuetext')).toBe('Too weak')
    expect(weak.text()).toContain('At least 12 characters')
    expect(weak.findAll('li.text-success')).toHaveLength(2)
    const strong = await mountSuspended(PasswordStrength, { props: { password: 'Correct-Horse-Battery-Staple-9!' } })
    expect(strong.find('[role="meter"]').attributes('aria-valuenow')).toBe('4')
    expect(strong.findAll('li.text-success')).toHaveLength(6)
  })
})
