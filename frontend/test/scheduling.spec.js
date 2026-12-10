import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const local = hours => new Date(Date.now() + hours * 3600000).toISOString().slice(0, 16)
const password = 'Example scheduling password'

async function signUp(page) {
  const email = 'browser-schedule-' + randomUUID() + '@example.test'
  await page.goto('/register')
  await page.getByLabel('Display name').fill('Scheduling Tester')
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/workspace$/)
}

async function fit(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width)
}

test('schedule, reschedule, deliver a reminder, and manage inbox on desktop and mobile', async ({ page }) => {
  test.setTimeout(90000)
  await signUp(page)
  await page.goto('/workspace/applications/new')
  await page.getByLabel('Company', { exact: true }).fill('Scheduling Browser Fixture')
  await page.getByLabel('Job title').fill('Engineer')
  await page.getByRole('button', { name: 'Save application' }).click()
  await expect(page.getByRole('heading', { name: 'Engineer', exact: true })).toBeVisible()
  const application = new URL(page.url()).pathname

  await page.getByRole('button', { name: 'Schedule interview', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('Activity title').fill('Technical round one')
  await dialog.getByLabel('Round number').fill('1')
  await dialog.getByLabel('Start date and time').fill(local(4))
  await dialog.getByLabel('Channel').selectOption('video')
  await dialog.getByLabel('Meeting URL').fill('https://example.test/video-call')
  await fit(page)
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('reminder times have passed')
  await dialog.getByRole('button', { name: 'Send reminder now' }).click()
  await expect(page.getByRole('link', { name: 'Technical round one' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Interview scheduled' })).toBeVisible()

  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/notifications?limit=5')
    return (await response.json()).meta.unreadCount
  }, { timeout: 12000 }).toBe(1)
  await page.getByRole('link', { name: 'Technical round one' }).click()
  await page.getByRole('button', { name: 'Reschedule' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Start date and time').fill(local(7))
  await dialog.getByLabel('Reason').fill('Recruiter moved the call')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await dialog.getByRole('button', { name: 'Skip past reminders' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Activity saved.' })).toBeVisible()
  await page.getByRole('button', { name: 'Complete or no-show' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Outcome').fill('Invited to next round')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Invited to next round')).toBeVisible()
  await page.goto(application)
  await expect(page.getByRole('heading', { name: 'Interview rescheduled' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Interview completed' })).toBeVisible()
  await expect(page.locator('.detail-badges').getByText('Saved')).toBeVisible()

  await page.getByRole('button', { name: 'Schedule assessment', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Activity title').fill('Take-home assessment')
  await dialog.getByLabel('Start date and time').fill(local(48))
  await dialog.getByLabel('Reminder offsets in minutes').clear()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Take-home assessment' })).toBeVisible()
  await page.getByRole('link', { name: 'Upcoming', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Upcoming', exact: true }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: 'Take-home assessment' })).toBeVisible()
  await fit(page)

  await page.getByLabel('Notifications, 1 unread', { exact: true }).click()
  await page.getByRole('link', { name: 'View all notifications' }).click()
  await expect(page.getByRole('heading', { name: 'Technical round one' })).toBeVisible()
  await expect(page.getByText('Previous schedule', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Mark read', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Mark unread' })).toBeVisible()
  await page.getByRole('button', { name: 'Mark unread' }).click()
  await expect(page.getByRole('button', { name: 'Mark read', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Mark all as read' }).click()
  await expect(page.getByRole('button', { name: 'Mark unread' })).toBeVisible()

  await page.getByRole('link', { name: 'Preferences', exact: true }).click()
  await page.getByLabel('Enable in-app notifications').uncheck()
  await page.getByLabel('Default reminder offsets in minutes').fill('90')
  await page.getByLabel('Time zone', { exact: true }).fill('Asia/Kolkata')
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Notification preferences saved.' })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Enable in-app notifications')).not.toBeChecked()
  await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue('Asia/Kolkata')
})
