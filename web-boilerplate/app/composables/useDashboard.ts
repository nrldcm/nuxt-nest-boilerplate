import { createSharedComposable } from '@vueuse/core'

const _useDashboard = () => {
  const router = useRouter()

  defineShortcuts({
    'g-h': () => router.push('/'),
    'g-u': () => router.push('/users'),
    'g-r': () => router.push('/roles'),
    'g-p': () => router.push('/policies'),
    'g-a': () => router.push('/audit-trail'),
    'g-m': () => router.push('/profile'),
    'g-n': () => router.push('/notifications'),
    'g-s': () => router.push('/settings')
  })

  return {}
}

export const useDashboard = createSharedComposable(_useDashboard)
