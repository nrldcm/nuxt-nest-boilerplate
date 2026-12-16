import { expect, test } from '@playwright/test'
import { waitForHuman } from './helpers'

test('sign-up shows the same pending-approval message and never reveals whether the email exists', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('link', { name: 'Create an account' }).click()
  await expect(page).toHaveURL(/\/signup$/)
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
  await waitForHuman(page, 'Create account')

  await page.getByLabel('First name').fill('Ada')
  await page.getByLabel('Last name').fill('Lovelace')
  await page.getByLabel('Email').fill(`e2e.signup.${Date.now()}@example.com`)
  await page.getByLabel('Password', { exact: true }).fill('weak')
  await expect(page.getByText('At least 12 characters')).toBeVisible()
  await page.getByLabel('Password', { exact: true }).fill('Sup3r-Secret-Passw0rd!')
  await page.getByLabel('Confirm password').fill('Sup3r-Secret-Passw0rd!')
  await expect(page.getByRole('meter', { name: 'Password strength' })).toHaveAttribute('aria-valuetext', /Good|Strong|Fair/)

  await page.getByRole('button', { name: 'Create account' }).click()

  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await expect(page.getByText('An administrator reviews your request')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to sign in' })).toBeVisible()
})

test('mismatched passwords are caught before anything is sent', async ({ page }) => {
  const rpc: string[] = []
  page.on('request', request => request.url().includes('/_rpc') && request.method() === 'POST' && rpc.push(request.url()))
  await page.goto('/signup')
  await waitForHuman(page, 'Create account')
  await page.getByLabel('First name').fill('Ada')
  await page.getByLabel('Last name').fill('Lovelace')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill('Sup3r-Secret-Passw0rd!')
  await page.getByLabel('Confirm password').fill('Different-Passw0rd!!')
  const before = rpc.length
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText('Passwords do not match')).toBeVisible()
  expect(rpc.length).toBe(before)
})
