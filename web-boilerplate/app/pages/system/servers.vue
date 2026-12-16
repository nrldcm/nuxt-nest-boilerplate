<script setup lang="ts">
definePageMeta({ permission: ['system:config:read', 'system:restart'] })
useSeoMeta({ title: 'Servers' })
</script>

<template>
  <PageShell id="system-servers" title="System console">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-6xl">
      <SystemTabs />
      <SystemGate>
        <SystemServers />
      </SystemGate>
    </div>
  </PageShell>
</template>
