import { expect, type Page } from '@playwright/test'

export const adminEmail = process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com'
export const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? 'Admin-Passw0rd!2026'

export async function waitForHuman(page: Page, name: string) {
  await expect(page.getByRole('button', { name, exact: true })).toBeEnabled({ timeout: 40_000 })
}

export async function signIn(page: Page) {
  await page.goto('/login')
  await waitForHuman(page, 'Sign in')
  await page.getByLabel('Email').fill(adminEmail)
  await page.getByLabel('Password', { exact: true }).fill(adminPassword)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('Welcome back')).toBeVisible()
}
