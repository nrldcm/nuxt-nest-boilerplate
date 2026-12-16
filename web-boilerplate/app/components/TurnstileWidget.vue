<script setup lang="ts">
// Console noise such as "Blocked script execution in 'about:blank' ... sandboxed" and the postMessage origin mismatch
// for https://challenges.cloudflare.com comes from frames the Cloudflare challenge iframe creates itself, not from this
// page's CSP or headers. It is harmless: the widget still produces a token.
const props = defineProps<{ siteKey: string, action?: string }>()
const token = defineModel<string>({ default: '' })
const failed = defineModel<boolean>('failed', { default: false })

const container = useTemplateRef<HTMLElement>('container')
let widgetId: string | undefined

onMounted(async () => {
  try {
    const turnstile = await loadTurnstile()
    if (!container.value) return
    widgetId = turnstile.render(container.value, {
      'sitekey': props.siteKey,
      'action': props.action,
      'theme': 'auto',
      'callback': (value) => {
        token.value = value
        failed.value = false
      },
      'expired-callback': () => {
        token.value = ''
      },
      'timeout-callback': () => {
        token.value = ''
      },
      'error-callback': () => {
        token.value = ''
        failed.value = true
      }
    })
  } catch {
    failed.value = true
  }
})

onBeforeUnmount(() => {
  if (widgetId) window.turnstile?.remove(widgetId)
})
</script>

<template>
  <div class="flex min-h-[65px] justify-center">
    <div ref="container" />
  </div>
</template>
