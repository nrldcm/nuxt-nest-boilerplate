<script setup lang="ts">
definePageMeta({ permission: 'system:schedule' })
useSeoMeta({ title: 'Planned activities' })
</script>

<template>
  <PageShell id="system-activities" title="System console">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-6xl">
      <SystemTabs />
      <SystemActivities />
    </div>
  </PageShell>
</template>
