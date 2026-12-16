import { expect, test, type Request } from '@playwright/test'

const email = process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com'
const password = process.env.E2E_ADMIN_PASSWORD ?? 'Admin-Passw0rd!2026'

test('sign in, list users, create a user, sign out', async ({ page }) => {
  const requests: Request[] = []
  page.on('request', request => requests.push(request))

  const newEmail = `e2e.${Date.now()}@example.com`

  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Sign in to Console' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({ timeout: 40_000 })
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()

  await expect(page.getByText('Welcome back')).toBeVisible()

  await page.getByRole('link', { name: 'Users' }).first().click()
  await expect(page).toHaveURL(/\/users$/)
  await page.getByPlaceholder('Search name or email').fill(email)
  await expect(page.getByText(email).first()).toBeVisible()

  await page.getByRole('button', { name: 'New user' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('First name').fill('Smoke')
  await dialog.getByLabel('Last name').fill('Test')
  await dialog.getByLabel('Email').fill(newEmail)
  await dialog.getByLabel('Initial password').fill('Vx9!quarry-Lantern-72')
  await dialog.getByRole('button', { name: 'Create user' }).click()

  await expect(page).toHaveURL(/\/users\/[0-9a-f-]{36}$/)
  await expect(page.getByText(newEmail).first()).toBeVisible()

  await page.getByRole('link', { name: 'All users' }).click()
  await page.getByPlaceholder('Search name or email').fill(newEmail)
  await expect(page.getByText(newEmail).first()).toBeVisible()

  const cookies = await page.context().cookies()
  const session = cookies.find(cookie => cookie.name === 'sid' || cookie.name === '__Host-sid')
  expect(session?.httpOnly).toBe(true)
  expect(session?.sameSite).toBe('Strict')

  const calls = requests.filter(request => request.url().includes('/_rpc') && request.method() === 'POST')
  expect(calls.length).toBeGreaterThan(0)
  for (const call of calls) {
    const body = call.postData() ?? ''
    expect(body.split('.')).toHaveLength(5)
    expect(body).not.toContain(newEmail)
    expect(body).not.toContain('users.create')
  }
  const foreign = requests.filter(request => !/^(data|blob):/.test(request.url()) && !request.url().startsWith(page.url().split('/').slice(0, 3).join('/')) && !request.url().startsWith('https://challenges.cloudflare.com/'))
  expect(foreign.map(request => request.url())).toEqual([])
  const direct = requests.filter(request => request.url().includes('/api/v1') || request.url().includes('localhost:3000'))
  expect(direct).toHaveLength(0)

  await page.getByRole('button', { name: /Super Admin/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login/)
  await page.goto('/users')
  await expect(page).toHaveURL(/\/login/)
})
