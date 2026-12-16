<script setup lang="ts">
const connection = useConnection()
const inapp = useInAppAuthenticator()
onMounted(() => void inapp.load())
defineProps<{
  id: string
  title: string
}>()
</script>

<template>
  <UDashboardPanel :id="id">
    <template #header>
      <ConnectionBanner v-if="connection.lost.value" />
      <StatusBanner />
      <UDashboardNavbar :title="title" :ui="{ right: 'gap-2' }">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>

        <template #right>
          <slot name="actions" />
          <InAppAuthenticator v-if="inapp.visible.value" />
          <NotificationBell />
        </template>
      </UDashboardNavbar>

      <UDashboardToolbar v-if="$slots.toolbar">
        <slot name="toolbar" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <slot />
    </template>
  </UDashboardPanel>
</template>
