<script setup lang="ts">
const route = useRoute()
const { can } = usePermissions()

/** Sections of the console. Planned activities have their own permission and also work when the console is off. */
const tabs = computed(() => [
  { label: 'Configuration', icon: 'i-lucide-sliders-horizontal', to: '/system', show: can('system:config:read') },
  { label: 'History', icon: 'i-lucide-history', to: '/system/history', show: can('system:config:read') },
  { label: 'Servers', icon: 'i-lucide-server', to: '/system/servers', show: can('system:config:read') || can('system:restart') },
  { label: 'Planned activities', icon: 'i-lucide-calendar-clock', to: '/system/activities', show: can('system:schedule') }
].filter(tab => tab.show))

/** A page below a section (one activity, a new activity) keeps its section marked. */
const isCurrent = (to: string) => route.path === to || (to !== '/system' && route.path.startsWith(`${to}/`))
</script>

<template>
  <nav aria-label="System console sections">
    <ul class="flex gap-1 overflow-x-auto pb-1">
      <li v-for="tab in tabs" :key="tab.to" class="shrink-0">
        <UButton
          :to="tab.to"
          :label="tab.label"
          :icon="tab.icon"
          color="neutral"
          :variant="isCurrent(tab.to) ? 'soft' : 'ghost'"
          :class="isCurrent(tab.to) ? 'font-semibold' : 'text-muted'"
          :aria-current="isCurrent(tab.to) ? 'page' : undefined"
        />
      </li>
    </ul>
  </nav>
</template>
