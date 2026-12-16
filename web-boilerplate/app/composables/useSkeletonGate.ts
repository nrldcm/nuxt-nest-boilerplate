export interface SkeletonGateOptions {
  /** Wait this long (ms) before showing anything, so quick answers never flash a placeholder. */
  delay?: number
  /** Once shown, keep the placeholder at least this long (ms) so it can be read as a state, not a flicker. */
  minimum?: number
}

/**
 * Turns a "busy" flag into a "show the placeholder" flag without flicker.
 * Busy for less than `delay` ms: never visible. Visible: stays for at least `minimum` ms.
 * On the server it is always false (server pages wait for their data, so there is nothing to wait for).
 */
export function useSkeletonGate(busy: MaybeRefOrGetter<boolean>, options: SkeletonGateOptions = {}): Readonly<Ref<boolean>> {
  const visible = ref(false)
  if (import.meta.server) return readonly(visible)

  const delay = options.delay ?? 150
  const minimum = options.minimum ?? 400
  let showTimer: ReturnType<typeof setTimeout> | undefined
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let shownAt = 0

  function stop() {
    clearTimeout(showTimer)
    clearTimeout(hideTimer)
    showTimer = undefined
    hideTimer = undefined
  }

  watch(() => toValue(busy), (isBusy) => {
    if (isBusy) {
      clearTimeout(hideTimer)
      hideTimer = undefined
      if (visible.value || showTimer !== undefined) return
      showTimer = setTimeout(() => {
        showTimer = undefined
        shownAt = Date.now()
        visible.value = true
      }, delay)
      return
    }
    clearTimeout(showTimer)
    showTimer = undefined
    if (!visible.value || hideTimer !== undefined) return
    const wait = shownAt + minimum - Date.now()
    if (wait <= 0) {
      visible.value = false
      return
    }
    hideTimer = setTimeout(() => {
      hideTimer = undefined
      visible.value = false
    }, wait)
  }, { immediate: true, flush: 'sync' })

  if (getCurrentScope()) onScopeDispose(stop)

  return readonly(visible)
}
