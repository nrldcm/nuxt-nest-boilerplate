/**
 * Warns before leaving a page that holds unsaved changes: in the app (a confirm dialog the page shows)
 * and when the tab is closed or reloaded (the browser's own prompt).
 */
export function useUnsavedGuard(dirty: MaybeRefOrGetter<boolean>) {
  const open = ref(false)
  let waiting: ((leave: boolean) => void) | null = null

  function settle(leave: boolean) {
    const resolve = waiting
    waiting = null
    open.value = false
    resolve?.(leave)
  }

  onBeforeRouteLeave(() => {
    if (!toValue(dirty)) return true
    waiting?.(false)
    open.value = true
    return new Promise<boolean>((resolve) => {
      waiting = resolve
    })
  })

  // Closing the dialog (Escape, the close button) means "stay".
  watch(open, (value) => {
    if (!value && waiting) settle(false)
  })

  if (import.meta.client) {
    useEventListener(window, 'beforeunload', (event: BeforeUnloadEvent) => {
      if (!toValue(dirty)) return
      event.preventDefault()
    })
  }

  return { open, leave: () => settle(true), stay: () => settle(false) }
}
