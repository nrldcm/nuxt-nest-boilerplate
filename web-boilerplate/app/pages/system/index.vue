<script setup lang="ts">
definePageMeta({ permission: 'system:config:read' })
useSeoMeta({ title: 'System console' })
</script>

<template>
  <PageShell id="system" title="System console">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-6xl">
      <SystemTabs />
      <SystemGate>
        <SystemConfig />
      </SystemGate>
    </div>
  </PageShell>
</template>
