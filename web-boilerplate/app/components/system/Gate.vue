<script setup lang="ts">
/** Shows the console only when the API has it turned on and this account may use it. */
const { availability, error, loading, refreshing, refresh } = useSystemConsole()
</script>

<template>
  <DataRegion
    label="system console"
    :loading="availability === 'checking' || loading"
    :refreshing="refreshing"
    :error="availability === 'unavailable' ? error : null"
    @retry="refresh()"
  >
    <template #skeleton>
      <SkeletonForm nav :sections="[3]" />
    </template>

    <SystemDisabled v-if="availability === 'disabled' || availability === 'blocked' || availability === 'denied'" :reason="availability" />
    <slot v-else-if="availability === 'enabled'" />
  </DataRegion>
</template>
