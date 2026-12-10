import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const password = 'example password 1'
const newPassword = 'example password 2'

async function signIn(page, email, value) {
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(value)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test('registration, refresh, account security and sign out', async ({ page, browser }) => {
  const email = randomUUID() + '@example.test'
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'One place for your next move.' })).toBeVisible()
  await page.getByRole('link', { name: 'Create your account' }).click()
  await page.getByLabel('Display name').fill('Test Applicant')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('status')).toContainText('Account created')
  await signIn(page, email, 'wrong password')
  await expect(page.getByRole('alert')).toContainText('Email or password is incorrect.')
  await signIn(page, email, password)
  await expect(page).toHaveURL(/\/workspace$/)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Your workspace' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.length)).toBe(0)

  const otherContext = await browser.newContext()
  try {
    const other = await otherContext.newPage()
    await other.goto('http://localhost:5174/workspace/security')
    await expect(other).toHaveURL(/\/login$/)
    await signIn(other, email, password)
    await expect(other).toHaveURL(/\/workspace\/security$/)

    await page.getByRole('link', { name: 'Account security', exact: true }).click()
    await expect(page.getByText('This session', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Revoke session' })).toBeVisible()
    expect(await page.evaluate(() => window.document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width)
    await page.getByRole('button', { name: 'Revoke session' }).click()
    await expect(page.getByRole('button', { name: 'Revoke session' })).toHaveCount(0)
    await other.reload()
    await expect(other).toHaveURL(/\/login$/)

    await page.getByLabel('Current password').fill(password)
    await page.getByLabel('New password').fill(newPassword)
    await page.getByRole('button', { name: 'Update password' }).click()
    await expect(page.getByRole('status')).toContainText('Password changed')
    await expect(page.getByText('This session', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
    await signIn(page, email, newPassword)
    await expect(page).toHaveURL(/\/workspace\/security$/)
    await page.getByRole('button', { name: 'Sign out this session' }).click()
    await expect(page).toHaveURL(/\/login$/)
  } finally {
    await otherContext.close()
  }
})
