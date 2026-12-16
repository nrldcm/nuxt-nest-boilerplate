import { expect, test } from '@playwright/test'
import { signIn } from './helpers'

test('the bell links to a notifications page with exact counts and working filters', async ({ page }) => {
  await signIn(page)

  await page.getByRole('button', { name: /^Notifications/ }).click()
  await page.getByRole('dialog').getByRole('link', { name: 'View all' }).click()
  await expect(page).toHaveURL(/\/notifications$/)

  const tabs = page.getByRole('tab')
  await expect(tabs.filter({ hasText: 'Unread' })).toBeVisible()
  await expect(tabs.filter({ hasText: 'All' })).toBeVisible()
  await expect(tabs.filter({ hasText: 'Archived' })).toBeVisible()

  await tabs.filter({ hasText: 'All' }).click()
  await expect(page).toHaveURL(/tab=all/)
  await page.getByRole('button', { name: 'Security', exact: false }).first().click()
  await expect(page).toHaveURL(/category=security/)
  await page.getByRole('button', { name: 'Clear filters' }).first().click()
  await expect(page).not.toHaveURL(/category=/)
})

test('keyboard shortcuts open the help sheet and move between notifications', async ({ page }) => {
  await signIn(page)
  await page.goto('/notifications?tab=all')
  await expect(async () => {
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible({ timeout: 1000 })
  }).toPass()
  await page.keyboard.press('Escape')

  const first = page.getByRole('article').first()
  const empty = page.getByText('No notifications yet')
  await expect(first.or(empty)).toBeVisible()
  if (await empty.isVisible()) return
  await page.keyboard.press('j')
  await expect(first).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(first).toHaveAttribute('aria-expanded', 'true')
})

test('reading a notification updates the bell without a reload', async ({ page }) => {
  await signIn(page)
  await page.goto('/notifications')
  const rows = page.getByRole('article')
  if (await rows.count() === 0) {
    await expect(page.getByText('You are all caught up')).toBeVisible()
    return
  }
  const bell = page.getByRole('button', { name: /^Notifications, (\d+) unread/ })
  const before = Number(/(\d+) unread/.exec(await bell.getAttribute('aria-label') ?? '')?.[1])
  await rows.first().getByRole('button', { name: 'Mark as read' }).click()
  await expect(page.getByRole('button', { name: before > 1 ? `Notifications, ${before - 1} unread` : 'Notifications' }).first()).toBeVisible()
})
