import { expect, test } from '@playwright/test'
import { waitForHuman } from './helpers'

test('forgot password answers the same way for any email', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await expect(page).toHaveURL(/\/forgot-password$/)

  await waitForHuman(page, 'Send reset link')
  await page.getByLabel('Email').fill(`nobody.${Date.now()}@example.com`)
  await page.getByRole('button', { name: 'Send reset link' }).click()

  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await expect(page.getByText('If an account exists for that address')).toBeVisible()
})

test('a reset link without a valid token explains itself and offers a new link', async ({ page }) => {
  await page.goto('/reset-password')
  await expect(page.getByRole('heading', { name: 'This link is not valid anymore' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Get a new link' })).toBeVisible()
})

test('the reset form shows the password rules and keeps the token out of the address bar', async ({ page }) => {
  await page.goto(`/reset-password#token=${'A'.repeat(43)}`)
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
  await expect(page).not.toHaveURL(/token/)
  await page.getByLabel('New password', { exact: true }).fill('abc')
  await expect(page.getByText('A symbol')).toBeVisible()
})
