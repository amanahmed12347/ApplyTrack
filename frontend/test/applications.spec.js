import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const password = 'Example application password'
const root = '/workspace/applications'
const origin = 'http://localhost:5174'
const company = 'Browser Fixture Systems'
const title = 'Platform Engineer'

async function signIn(page, email) {
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace(?:\/applications(?:\/[a-f0-9]{24})?)?$/)
}

async function account(page) {
  const email = 'browser-app-' + randomUUID() + '@example.test'
  await page.goto('/register')
  await page.getByLabel('Display name').fill('Application Tester')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await signIn(page, email)
  return email
}

async function checkWidth(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width)
}

async function patchInOtherTab(page, path, data) {
  const api = '/api/v1/applications/' + path.split('/').at(-1)
  const result = await page.request.get(api)
  const version = (await result.json()).data.version
  const csrf = await page.request.get('/api/v1/auth/csrf')
  const token = (await csrf.json()).data.token
  const updated = await page.request.patch(api, {
    data, headers: { Origin: origin, 'X-CSRF-Token': token, 'If-Match': String(version) },
  })
  expect(updated.status()).toBe(200)
}

test('application lifecycle, stale draft, duplicate recovery and account isolation', async ({ page }) => {
  test.setTimeout(120000)
  const email = await account(page)
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Applications' }).click()
  await expect(page.getByRole('heading', { name: 'No applications yet' })).toBeVisible()
  await page.getByRole('link', { name: 'Add application', exact: true }).click()
  await page.getByLabel('Company', { exact: true }).fill(company)
  await page.getByLabel('Job title').fill(title)
  await page.getByLabel('Employment type').selectOption('full_time')
  await page.getByLabel('Work mode').selectOption('remote')
  await page.getByLabel('Description').fill('<img src=x onerror=alert(1)> Plain text for testing.')
  const posting = 'https://example.test/jobs/' + randomUUID()
  await page.getByLabel('Posting URL').fill(posting + '?utm_source=share')
  await checkWidth(page)
  await page.getByRole('button', { name: 'Save application' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  const details = new URL(page.url()).pathname
  await page.reload()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await expect(page.getByText('<img src=x onerror=alert(1)> Plain text for testing.', { exact: true })).toBeVisible()
  await expect(page.locator('.job-description img')).toHaveCount(0)
  await checkWidth(page)

  await page.getByRole('button', { name: 'Change status' }).click()
  await page.getByLabel('New status').selectOption('interview')
  await page.getByLabel('Reason').fill('Recruiter reached out')
  await page.getByRole('button', { name: 'Save status' }).click()
  await expect(page.getByRole('heading', { name: 'Status changed' })).toBeVisible()
  await expect(page.getByText('Recruiter reached out')).toBeVisible()

  await page.getByRole('link', { name: 'Edit application' }).click()
  await page.getByLabel('Job title').fill('Senior Platform Engineer')
  await page.getByRole('link', { name: 'Cancel' }).click()
  await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  await patchInOtherTab(page, details, { location: 'Pune' })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Your draft is still here.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Review latest version' }).click()
  await expect(page.getByText('Your draft · Senior Platform Engineer')).toBeVisible()
  await page.getByRole('button', { name: 'Keep draft and use latest version' }).click()
  await expect(page.getByLabel('Job title')).toHaveValue('Senior Platform Engineer')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('heading', { name: 'Senior Platform Engineer' })).toBeVisible()
  await expect(page.locator('.job-facts').getByText('Pune')).toBeVisible()

  await page.goto(root + '/new')
  await page.getByLabel('Company', { exact: true }).fill(company)
  await page.getByLabel('Job title').fill('Duplicate draft')
  await page.getByLabel('Posting URL').fill(posting)
  await page.getByRole('button', { name: 'Save application' }).click()
  await expect(page.getByRole('alert')).toContainText('This posting is already saved.')
  await expect(page.getByLabel('Job title')).toHaveValue('Duplicate draft')
  await page.getByRole('link', { name: 'Open existing application' }).click()
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(page).toHaveURL(origin + details)

  await page.getByRole('link', { name: '← Applications' }).click()
  await page.getByRole('searchbox').fill('Browser Fixture')
  await page.getByText('All statuses', { exact: true }).click()
  await page.getByRole('checkbox', { name: 'Interview', exact: true }).check()
  await page.getByText('All statuses', { exact: true }).click()
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page).toHaveURL(/search=Browser\+Fixture.*status=interview/)
  await page.reload()
  await expect(page.getByRole('link', { name: 'Senior Platform Engineer' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page).toHaveURL(origin + root)
  await page.goBack()
  await expect(page.getByRole('searchbox')).toHaveValue('Browser Fixture')
  await checkWidth(page)

  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No matching applications' })).toBeVisible()
  await page.getByRole('button', { name: 'Archived', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Senior Platform Engineer' })).toBeVisible()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Application restored.')

  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await account(page)
  await page.goto(root)
  await expect(page.getByRole('heading', { name: 'No applications yet' })).toBeVisible()
  await page.goto(details)
  await expect(page.getByRole('alert')).toContainText('This application is unavailable.')
  await expect(page.getByText('Senior Platform Engineer')).toHaveCount(0)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await signIn(page, email)
  await page.goto(details)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Permanent cleanup is queued.' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'No applications yet' })).toBeVisible()
})
