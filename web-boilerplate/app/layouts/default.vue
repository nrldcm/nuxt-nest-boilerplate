<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'

const route = useRoute()
const { can } = usePermissions()
const { me } = useAuth()
useDashboard()
useNotificationSync()
const systemConsole = useSystemConsole()

const open = ref(false)

interface NavItem extends Omit<NavigationMenuItem, 'children'> {
  permission?: string
  /** Hidden while false, for entries that exist only when the API says so. */
  visibleWhen?: boolean
  children?: NavItem[]
}

function visible(items: NavItem[]): NavigationMenuItem[] {
  return items
    .filter(item => (!item.permission || can(item.permission)) && item.visibleWhen !== false)
    .map(({ permission: _permission, visibleWhen: _visibleWhen, children, ...item }) => ({
      ...item,
      ...(children ? { children: visible(children) } : {}),
      onSelect: () => {
        open.value = false
      }
    }))
}

const links = computed<NavigationMenuItem[][]>(() => [visible([
  { label: 'Dashboard', icon: 'i-lucide-layout-dashboard', to: '/', exact: true },
  { label: 'Users', icon: 'i-lucide-users', to: '/users', permission: 'users:read' },
  { label: 'Sign-up approvals', icon: 'i-lucide-user-check', to: '/approvals', permission: 'users:approve' },
  { label: 'Recovery requests', icon: 'i-lucide-life-buoy', to: '/recovery-requests', permission: 'users:reset-mfa' },
  { label: 'Roles', icon: 'i-lucide-user-cog', to: '/roles', permission: 'roles:read' },
  { label: 'Permissions', icon: 'i-lucide-key-round', to: '/permissions', permission: 'permissions:read' },
  { label: 'Single sign-on', icon: 'i-lucide-app-window', to: '/sso-clients', permission: 'sso-clients:read' },
  { label: 'System console', icon: 'i-lucide-terminal', to: systemConsole.home.value, visibleWhen: systemConsole.visible.value },
  { label: 'Planned activities', icon: 'i-lucide-calendar-clock', to: '/system/activities', permission: 'system:schedule', visibleWhen: !systemConsole.visible.value },
  {
    label: 'Access policies',
    icon: 'i-lucide-scale',
    to: '/policies',
    permission: 'policies:read',
    defaultOpen: true,
    type: 'trigger',
    children: [
      { label: 'Policies', to: '/policies', exact: true, permission: 'policies:read' },
      { label: 'Simulate', to: '/policies/simulate', permission: 'policies:simulate' }
    ]
  },
  {
    label: 'Audit',
    icon: 'i-lucide-scroll-text',
    to: '/audit-trail',
    defaultOpen: true,
    type: 'trigger',
    children: [
      { label: 'Audit trail', to: '/audit-trail', permission: 'audit-trail:read' },
      { label: 'Audit logs', to: '/audit-logs', permission: 'audit-trail:read' },
      { label: 'Request logs', to: '/request-logs', permission: 'audit-logs:read' }
    ]
  }
]).filter(item => !item.children || item.children.length > 0), visible([
  { label: 'Notifications', icon: 'i-lucide-bell', to: '/notifications' },
  { label: 'Settings', icon: 'i-lucide-settings', to: '/settings', permission: 'settings:read' },
  { label: 'Profile & security', icon: 'i-lucide-user-round-cog', to: '/profile' }
])])

const groups = computed(() => [{
  id: 'links',
  label: 'Go to',
  items: [
    ...links.value.flat().flatMap(item => item.children ?? [item]).map(item => ({ label: item.label, icon: item.icon, to: item.to })),
    { label: 'What’s new', icon: 'i-lucide-sparkles', to: '/whats-new' }
  ]
}])

watch(() => route.fullPath, () => {
  open.value = false
})
</script>

<template>
  <UDashboardGroup unit="rem">
    <UDashboardSidebar
      id="default"
      v-model:open="open"
      collapsible
      resizable
      class="bg-elevated/25"
      :ui="{ footer: 'lg:border-t lg:border-default' }"
    >
      <template #header="{ collapsed }">
        <AppBrand :collapsed="collapsed" />
      </template>

      <template #default="{ collapsed }">
        <UDashboardSearchButton :collapsed="collapsed" class="bg-transparent ring-default" />

        <UNavigationMenu
          :collapsed="collapsed"
          :items="links[0]"
          orientation="vertical"
          tooltip
          popover
        />

        <UNavigationMenu
          :collapsed="collapsed"
          :items="links[1]"
          orientation="vertical"
          tooltip
          class="mt-auto"
        />
      </template>

      <template #footer="{ collapsed }">
        <div class="flex w-full flex-col gap-1">
          <WhatsNewLink :collapsed="collapsed" />
          <UserMenu v-if="me" :collapsed="collapsed" />
        </div>
      </template>
    </UDashboardSidebar>

    <UDashboardSearch :groups="groups" />

    <slot />
  </UDashboardGroup>
</template>
