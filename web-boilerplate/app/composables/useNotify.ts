export function useNotify() {
  const toast = useToast()

  function error(err: unknown, title?: string): ErrorInfo {
    const info = describeError(err)
    if (isSessionError(err) || isStepUpCancelled(err)) return info
    toast.add({
      title: title ?? info.title,
      description: info.message,
      color: 'error',
      icon: 'i-lucide-circle-x',
      duration: 8000
    })
    return info
  }

  function success(title: string, description?: string) {
    toast.add({ title, description, color: 'success', icon: 'i-lucide-circle-check' })
  }

  return { error, success }
}
