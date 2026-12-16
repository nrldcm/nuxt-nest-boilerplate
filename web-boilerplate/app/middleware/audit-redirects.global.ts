// The audit pages changed places: old links with the filters of the old page go to the page that has them now.
export default defineNuxtRouteMiddleware((to) => {
  const target = legacyAuditRedirect(to.path, to.query)
  if (target) return navigateTo(target, { replace: true })
})
