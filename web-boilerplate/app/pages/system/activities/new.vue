<script setup lang="ts">
definePageMeta({ permission: 'system:schedule' })
useSeoMeta({ title: 'Plan an activity' })

async function saved() {
  await navigateTo('/system/activities')
}
</script>

<template>
  <PageShell id="system-activity-new" title="System console">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-6xl">
      <SystemTabs />
      <div>
        <h1 class="text-lg font-semibold text-highlighted">
          Plan an activity
        </h1>
        <p class="text-sm text-muted">
          People are told ahead of time, in plain words, and it happens by itself at the time you choose.
        </p>
      </div>
      <SystemActivityForm @saved="saved" />
    </div>
  </PageShell>
</template>
