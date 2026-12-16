<script setup lang="ts">
// A Nuxt UI skeleton without its own screen reader announcements: the surrounding region says "loading" once,
// and every skeleton layout is hidden from assistive technology.
defineOptions({ inheritAttrs: false })
</script>

<template>
  <USkeleton
    v-bind="$attrs"
    :role="undefined"
    :aria-live="undefined"
    :aria-busy="undefined"
    :aria-label="undefined"
    class="bg-accented/70"
  />
</template>
