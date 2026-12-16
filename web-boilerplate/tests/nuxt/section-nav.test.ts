import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SectionNav from '~/components/SectionNav.vue'

const groups = [
  { label: 'Availability', items: [{ label: 'Features', value: 'features', icon: 'i-lucide-toggle-right' }, { label: 'Maintenance', value: 'maintenance', icon: 'i-lucide-wrench' }] },
  { label: 'Accounts', items: [{ label: 'Two-step verification', value: 'mfa', icon: 'i-lucide-shield-check' }] }
]

describe('SectionNav', () => {
  it('groups the sections, marks the current one, and changes section on click', async () => {
    const wrapper = await mountSuspended(SectionNav, { props: { groups, label: 'Settings sections', modelValue: 'features' } })
    const nav = wrapper.find('nav[aria-label="Settings sections"]')
    expect(nav.text()).toContain('Availability')
    expect(nav.text()).toContain('Accounts')
    expect(nav.findAll('[aria-current="page"]').map(item => item.text())).toEqual(['Features'])
    await nav.findAll('button').find(button => button.text() === 'Two-step verification')!.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['mfa']])
  })

  it('offers the same sections as a dropdown on small screens', async () => {
    const wrapper = await mountSuspended(SectionNav, { props: { groups, label: 'Settings sections', modelValue: 'mfa' } })
    const select = wrapper.find('[role="combobox"][aria-label="Settings sections"]')
    expect(select.text()).toContain('Two-step verification')
    expect(select.classes()).toContain('lg:hidden')
  })
})
