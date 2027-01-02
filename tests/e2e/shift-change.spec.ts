// A screen left open across a shift change moves to the new shift by itself: at 18:00 the day shift's people leave the
// map and the standby list (the night shift is empty until control logs it, with "Same as the day shift" to copy).
import { devices, expect, test } from '@playwright/test';

test.use({ ...(({ defaultBrowserType, ...d }) => d)(devices['Desktop Chrome']), viewport: { width: 1440, height: 900 }, baseURL: process.env.BASE_URL ?? 'http://localhost:4173' });

test('day shift people go away at 18:00 without a reload', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-01-05T17:58:00Z') }); // Ghana is on UTC
  await page.goto('/');
  await page.getByTestId('login-coordinator').click();
  if (await page.getByTestId('tour').waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await page.getByTestId('tour-skip').click();
  await page.goto('/#/standby');
  await expect(page.getByTestId('group-row')).toHaveCount(2, { timeout: 15000 }); // demo: day shift groups at A02 and C06
  await expect(page.getByTestId('shift-label')).toContainText('Day shift');

  await page.clock.runFor(3 * 60_000); // 18:01
  await expect(page.getByTestId('shift-label')).toContainText('Night shift');
  await expect(page.getByTestId('group-row')).toHaveCount(0);
  await expect(page.getByTestId('copy-shift')).toContainText('Same as the day shift (2)');

  // the main map drops them too
  await page.goto('/#/');
  await page.waitForTimeout(500);
  await expect(page.locator('[data-post]')).toHaveCount(0);
});
