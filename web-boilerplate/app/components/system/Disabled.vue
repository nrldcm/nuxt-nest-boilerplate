<script setup lang="ts">
defineProps<{
  /** `disabled`: the API has no console. `blocked`: the console is on but not for this network address. `denied`: no permission. */
  reason: 'disabled' | 'blocked' | 'denied'
}>()
</script>

<template>
  <div class="flex flex-col gap-3 rounded-lg border border-dashed border-accented p-6 sm:p-10" role="region" aria-labelledby="system-off-title">
    <UIcon :name="reason === 'disabled' ? 'i-lucide-power-off' : 'i-lucide-lock'" class="size-6 text-muted" />
    <template v-if="reason === 'disabled'">
      <h2 id="system-off-title" class="text-base font-semibold text-highlighted">
        {{ DISABLED_TITLE }}
      </h2>
      <p class="text-sm text-muted">
        The API only has a console when it starts with it enabled. To turn it on:
      </p>
      <ol class="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-default">
        <li v-for="step in DISABLED_STEPS" :key="step">
          {{ step }}
        </li>
      </ol>
    </template>
    <template v-else-if="reason === 'blocked'">
      <h2 id="system-off-title" class="text-base font-semibold text-highlighted">
        The console is not open to this network address
      </h2>
      <p class="text-sm text-muted">
        The API limits the console to the addresses in SYSTEM_CONSOLE_IP_ALLOWLIST. Use an allowed network, or add this address to the list in the API's environment.
      </p>
    </template>
    <template v-else>
      <h2 id="system-off-title" class="text-base font-semibold text-highlighted">
        You do not have access to the console
      </h2>
      <p class="text-sm text-muted">
        It needs the system:config:read or system:restart permission.
      </p>
    </template>
  </div>
</template>
