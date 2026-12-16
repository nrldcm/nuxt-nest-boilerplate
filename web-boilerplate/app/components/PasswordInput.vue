<script setup lang="ts">
defineOptions({ inheritAttrs: false })

const value = defineModel<string>({ default: '' })
const attrs = useAttrs()
const shown = ref(false)
const refused = ref(false)

/** A new password must be typed, so the person knows it: no pasting or dropping it in. Signing in still allows it. */
const typeOnly = computed(() => attrs.autocomplete === 'new-password')

function refuse(event: Event) {
  if (!typeOnly.value) return
  event.preventDefault()
  refused.value = true
}

/** Nobody copies a password out of a box, shown or not. */
function noCopy(event: Event) {
  event.preventDefault()
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <UInput
      v-model="value"
      v-bind="$attrs"
      :type="shown ? 'text' : 'password'"
      autocapitalize="off"
      spellcheck="false"
      :ui="{ trailing: 'pe-1' }"
      @paste="refuse"
      @drop="refuse"
      @copy="noCopy"
      @cut="noCopy"
    >
      <template #trailing>
        <UButton
          color="neutral"
          variant="link"
          size="sm"
          :icon="shown ? 'i-lucide-eye-off' : 'i-lucide-eye'"
          :aria-label="shown ? 'Hide password' : 'Show password'"
          :aria-pressed="shown"
          @click="shown = !shown"
        />
      </template>
    </UInput>
    <p v-if="refused" class="text-xs text-warning" role="status">
      Type your password. Pasting is turned off here.
    </p>
  </div>
</template>
