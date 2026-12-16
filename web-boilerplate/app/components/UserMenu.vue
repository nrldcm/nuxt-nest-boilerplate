<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'

defineProps<{
  collapsed?: boolean
}>()

const colorMode = useColorMode()
const { me, signOut } = useAuth()

const name = computed(() => me.value ? fullName(me.value) : '')

function roleLabel(role: string): string {
  const words = role.replace(/[_-]+/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const items = computed<DropdownMenuItem[][]>(() => ([[{
  type: 'label',
  slot: 'account' as const
}], [{
  label: 'Profile',
  icon: 'i-lucide-user',
  to: '/profile'
}], [{
  label: 'Appearance',
  icon: 'i-lucide-sun-moon',
  children: [{
    label: 'Light',
    icon: 'i-lucide-sun',
    type: 'checkbox',
    checked: colorMode.value === 'light',
    onSelect(e: Event) {
      e.preventDefault()
      colorMode.preference = 'light'
    }
  }, {
    label: 'Dark',
    icon: 'i-lucide-moon',
    type: 'checkbox',
    checked: colorMode.value === 'dark',
    onSelect(e: Event) {
      e.preventDefault()
      colorMode.preference = 'dark'
    }
  }, {
    label: 'System',
    icon: 'i-lucide-monitor',
    type: 'checkbox',
    checked: colorMode.preference === 'system',
    onSelect(e: Event) {
      e.preventDefault()
      colorMode.preference = 'system'
    }
  }]
}], [{
  label: 'Sign out',
  icon: 'i-lucide-log-out',
  onSelect: () => signOut()
}]]))
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'center', collisionPadding: 12 }"
    :ui="{ content: collapsed ? 'w-56' : 'w-(--reka-dropdown-menu-trigger-width) min-w-56' }"
  >
    <UButton
      :label="collapsed ? undefined : name"
      :trailing-icon="collapsed ? undefined : 'i-lucide-chevrons-up-down'"
      color="neutral"
      variant="ghost"
      block
      :square="collapsed"
      class="data-[state=open]:bg-elevated"
      :ui="{ trailingIcon: 'text-dimmed' }"
    >
      <template #leading>
        <UAvatar :text="me ? initials(me) : '?'" size="2xs" />
      </template>
    </UButton>

    <template #account>
      <div v-if="me" class="flex min-w-0 flex-col gap-0.5 text-left">
        <span class="truncate font-semibold text-highlighted">{{ name }}</span>
        <span class="truncate text-xs font-normal text-muted" :title="me.email">{{ me.email }}</span>
        <span class="mt-1.5 flex flex-wrap gap-1">
          <UBadge
            v-for="role in me.roles"
            :key="role.id"
            :label="roleLabel(role.name)"
            color="neutral"
            variant="outline"
            size="sm"
          />
          <UBadge
            v-if="me.department"
            :label="me.department"
            color="info"
            variant="subtle"
            size="sm"
          />
        </span>
      </div>
    </template>
  </UDropdownMenu>
</template>
