// A control-room computer with no GPS: the browser puts it in Accra (wrong). Control sets "This computer is at HQ"
// in Settings; the map then shows HQ, and after a reload it is still HQ.
import { devices, expect, test } from '@playwright/test';

test.use({ ...(({ defaultBrowserType, ...d }) => d)(devices['Desktop Chrome']), viewport: { width: 1440, height: 900 }, baseURL: process.env.BASE_URL ?? 'http://localhost:4173', permissions: ['geolocation'], geolocation: { latitude: 5.6037, longitude: -0.187, accuracy: 150 } });

test('a computer the browser puts far away can be set to HQ', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('login-coordinator').click();
  if (await page.getByTestId('tour').waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await page.getByTestId('tour-skip').click();
  await page.goto('/#/map');
  await page.goto('/#/sync');
  await expect(page.getByTestId('device-location-now')).toContainText('far from the estate');
  await page.getByTestId('set-hq').click();
  await expect(page.getByTestId('device-location-now')).toContainText('Set to HQ');
  await page.goto('/#/map');
  await expect(page.getByTestId('capsule-coords')).toContainText('At HQ');
  await page.reload();
  await expect(page.getByTestId('capsule-coords')).toContainText('At HQ', { timeout: 10000 });
  await page.waitForTimeout(1500);
  await expect(page.getByText(/far from the estate/)).toHaveCount(0); // no warning once set
  await page.getByTestId('rail-locate').click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'shots/hq-location.png' });
  await page.goto('/#/sync');
  await page.getByTestId('use-gps').click();
  await expect(page.getByTestId('device-location-now')).not.toContainText('Set to HQ');
});
