import type { FormError } from '@nuxt/ui'

export function useFormErrors() {
  const fieldErrors = ref<Record<string, string>>({})
  const formError = ref('')

  function apply(info: ErrorInfo): FormError[] {
    fieldErrors.value = info.fieldErrors
    formError.value = Object.keys(info.fieldErrors).length ? '' : info.message
    return Object.entries(info.fieldErrors).map(([name, message]) => ({ name, message }))
  }

  function reset() {
    fieldErrors.value = {}
    formError.value = ''
  }

  return { fieldErrors, formError, apply, reset }
}
