import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WhatsNewPage from '~/pages/whats-new.vue'
import { WHATS_NEW } from '~/data/whats-new'

describe('What\'s new page', () => {
  it('shows every release with its sections and items', async () => {
    const wrapper = await mountSuspended(WhatsNewPage)
    const latest = WHATS_NEW[0]!
    expect(wrapper.text()).toContain(latest.title)
    expect(wrapper.findAll('article')).toHaveLength(WHATS_NEW.length)
    expect(wrapper.findAll('article section')).toHaveLength(WHATS_NEW.reduce((sum, release) => sum + release.sections.length + (release.specs?.length ? 1 : 0), 0))
    expect(wrapper.findAll('article dt').map(dt => dt.text())).toEqual(WHATS_NEW.flatMap(release => release.specs ?? []).map(spec => spec.label))
    expect(wrapper.findAll('article li')).toHaveLength(WHATS_NEW.flatMap(release => release.sections).reduce((sum, section) => sum + section.items.length, 0))
  })
})
