export default defineNuxtRouteMiddleware(async (to) => {
  const { me, load } = useAuth()
  const { canAny } = usePermissions()

  if (!me.value) {
    try {
      await load()
    } catch (error) {
      if (!isConnectionError(error)) throw error
      // Who is signed in can't be checked right now: the app shows the reconnect page instead of a blank one.
      useConnection().signInUnknown.value = true
      return
    }
  }

  if (to.meta.public) {
    if (me.value && to.path === '/login') {
      const target = safeRedirect(to.query.redirect)
      return navigateTo(target, { external: isServerRoute(target) })
    }
    return
  }

  if (!me.value) {
    return navigateTo({ path: '/login', query: to.fullPath === '/' ? {} : { redirect: to.fullPath } })
  }

  const required = to.meta.permission
  if (required) {
    const list = Array.isArray(required) ? required : [required]
    if (!canAny(list)) {
      return abortNavigation(createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'You do not have access to this page.' }))
    }
  }
})
