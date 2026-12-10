import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const origin = 'http://localhost:5174'
const password = 'Visual tracking fixture password'
test.use({ actionTimeout: 10000 })

async function signUp(page) {
  const email = 'visual-insights-' + randomUUID() + '@example.test'
  await page.goto('/register')
  await page.getByLabel('Display name').fill('Insights Tester')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace$/)
}

async function widthFits(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width)
}

async function fillApplication(page, title, url) {
  await page.goto('/workspace/applications/new')
  await page.getByLabel('Company', { exact: true }).fill('Tracking Browser Fixture')
  await page.getByLabel('Job title').fill(title)
  await page.getByLabel('Location', { exact: true }).fill('Pune')
  if (url) await page.getByLabel('Posting URL').fill(url)
}

test('dashboard, board, calendar and duplicate review form one workspace', async ({ page }) => {
  test.setTimeout(100000)
  await signUp(page)
  await expect(page.getByRole('heading', { name: 'Monthly submissions' })).toBeVisible()
  await expect(page.getByText('Not enough data', { exact: true })).toHaveCount(2)
  const url = 'https://example.test/jobs/' + randomUUID()
  await fillApplication(page, 'Sample Engineer', url)
  await page.getByLabel('Status', { exact: true }).selectOption('applied')
  await page.getByLabel('Actual application date').fill('2025-01-15')
  await page.getByRole('button', { name: 'Save application' }).click()
  await expect(page.getByRole('heading', { name: 'Sample Engineer', exact: true })).toBeVisible()
  const details = new URL(page.url()).pathname

  const nav = page.getByRole('navigation', { name: 'Workspace' })
  await nav.getByRole('link', { name: 'Dashboard', exact: true }).click()
  await expect(page.getByText('0 of 1 submitted applications have a recorded employer response')).toBeVisible()
  await widthFits(page)
  await page.locator('.metric-tile').filter({ hasText: 'Applied' }).click()
  await expect(page).toHaveURL(/status=applied/)
  await page.getByRole('link', { name: 'Board view' }).click()
  const applied = page.getByRole('region', { name: 'Applied column' })
  await expect(applied.getByRole('link', { name: 'Sample Engineer' })).toBeVisible()
  await widthFits(page)
  await applied.getByRole('button', { name: 'Change status' }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('New status').selectOption('interview')
  const endpoint = '/api/v1/applications/' + details.split('/').at(-1)
  const version = (await (await page.request.get(endpoint)).json()).data.version
  const csrf = (await (await page.request.get('/api/v1/auth/csrf')).json()).data.token
  const other = await page.request.patch(endpoint, {
    data: { title: 'Updated Engineer' }, headers: { Origin: origin, 'X-CSRF-Token': csrf, 'If-Match': String(version) },
  })
  expect(other.status()).toBe(200)
  await dialog.getByRole('button', { name: 'Save status' }).click()
  await expect(dialog.getByRole('alert')).toContainText('This application changed.')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(applied.getByRole('link', { name: 'Updated Engineer' })).toBeVisible()
  await applied.getByRole('button', { name: 'Change status' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('New status').selectOption('interview')
  await dialog.getByRole('button', { name: 'Save status' }).click()
  await expect(page.getByRole('region', { name: 'Interview column' }).getByRole('link', { name: 'Updated Engineer' })).toBeVisible()

  await nav.getByRole('link', { name: 'Calendar', exact: true }).click()
  const initialMonth = await page.getByRole('region', { name: 'Calendar month' }).getByRole('heading').innerText()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByRole('region', { name: 'Calendar month' }).getByRole('heading')).not.toHaveText(initialMonth)
  await page.getByRole('button', { name: 'Schedule activity' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Select application' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Activity title').fill('Calendar technical screen')
  await dialog.getByLabel('Reminder offsets in minutes').clear()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Selected date' }).getByRole('link', { name: 'Calendar technical screen' })).toBeVisible()
  await widthFits(page)
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Calendar month' }).getByRole('heading')).toHaveText(initialMonth)
  await page.getByRole('button', { name: 'Next month' }).click()
  await page.getByRole('link', { name: 'Calendar technical screen' }).click()
  await expect(page.getByRole('button', { name: 'Reschedule', exact: true })).toBeVisible()

  await fillApplication(page, 'Updated Engineer')
  await page.getByRole('button', { name: 'Save application' }).click()
  dialog = page.getByRole('dialog', { name: 'Review duplicate matches' })
  await expect(dialog.getByText('These applications have similar details.', { exact: false })).toBeVisible()
  await dialog.getByRole('button', { name: 'Save as separate' }).click()
  await expect(page.getByRole('heading', { name: 'Updated Engineer' })).toBeVisible()
  expect(new URL(page.url()).pathname).not.toBe(details)

  await page.goto(details)
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Application archived.' })).toBeVisible()
  await fillApplication(page, 'Updated Engineer', url + '?utm_source=share')
  await page.getByRole('button', { name: 'Save application' }).click()
  dialog = page.getByRole('dialog', { name: 'Review duplicate matches' })
  await expect(dialog.getByRole('alert')).toContainText('This posting is already saved.')
  await dialog.getByRole('button', { name: 'Restore existing application' }).click()
  await expect(dialog.getByRole('button', { name: 'Restore existing application' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Create new posting instance' }).click()
  await dialog.getByLabel('Why is this a new posting?').fill('A separate requisition was opened.')
  await dialog.getByRole('button', { name: 'Save as deliberate repost' }).click()
  await expect(page.getByRole('heading', { name: 'Deliberate repost recorded' })).toBeVisible()
  expect(new URL(page.url()).pathname).not.toBe(details)
})
