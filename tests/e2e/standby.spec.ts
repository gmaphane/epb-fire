// The control-room radio call, end to end (demo build):
// "I have 2 people along compartment C06" → control finds C06, clicks its edge, types 2 → a group icon with 2 people
// appears and the app says whether it is a good spot. Run on a desktop screen and on a phone.
import { devices, expect, test, type Page } from '@playwright/test';
import { DEMO_COMPARTMENTS, DEMO_ROADS } from '../../src/data/demoSeed';

const SIZES = [
  // the config's default device is a phone: the desktop run needs a real desktop browser (mouse, no touch)
  { name: 'desktop', use: { ...(({ defaultBrowserType, ...d }) => d)(devices['Desktop Chrome']), viewport: { width: 1440, height: 900 } } },
  { name: 'phone', use: (({ defaultBrowserType, ...d }) => d)(devices['Pixel 7']) },
];

async function open(page: Page) {
  await page.goto('/');
  await page.getByTestId('login-coordinator').click();
  if (await page.getByTestId('tour').waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await page.getByTestId('tour-skip').click();
  await page.goto('/#/standby');
  await expect(page.getByTestId('standby-screen')).toBeVisible();
  await expect(page.getByTestId('group-row')).toHaveCount(2, { timeout: 15000 }); // demo: groups at A02 and C06
}

/** Click the map at a longitude/latitude (finds the pixel through the Leaflet map). */
async function clickAt(page: Page, lon: number, lat: number) {
  const map = page.getByTestId('standby-map');
  const pt = await map.evaluate((el, [lo, la]) => {
    const m = (el as any).__map;
    const p = m.latLngToContainerPoint([la, lo]);
    return { x: p.x, y: p.y };
  }, [lon, lat]);
  await map.click({ position: pt });
}

for (const size of SIZES) {
  test.describe(`standby by radio (${size.name})`, () => {
    test.use({ ...size.use, baseURL: process.env.BASE_URL ?? 'http://localhost:4173' });

    test('find the compartment, click its edge, type 2: icon with 2 people and a spot check', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await open(page);

      // "compartment C06": type what the field said
      await page.getByTestId('find-comp-input').fill('C06');
      await page.getByTestId('find-comp-hit').first().click();
      await page.waitForTimeout(600);

      // click the middle of its top edge (the side facing outside the estate)
      const ring = (DEMO_COMPARTMENTS.find((c) => c.code === 'DEMO-C06')!.geojson as GeoJSON.Polygon).coordinates[0];
      await clickAt(page, (ring[2][0] + ring[3][0]) / 2, (ring[2][1] + ring[3][1]) / 2);
      const form = page.getByTestId('post-form');
      await expect(form).toBeVisible();
      await expect(page.getByTestId('post-place')).toContainText('DEMO-C06');

      // the number box has the focus: just type 2 and press Enter
      await expect(page.getByTestId('people-count')).toBeFocused();
      await page.keyboard.type('2');
      await expect(page.getByTestId('people-count')).toHaveValue('2');
      const check = page.getByTestId('spot-check');
      await expect(check).toBeVisible();
      const verdict = await check.getAttribute('data-verdict');
      expect(['good', 'ok', 'poor']).toContain(verdict);
      await expect(page.getByTestId('spot-headline')).not.toBeEmpty();
      // on a desktop the form takes the side panel (nothing scrolls behind it)
      if (size.name === 'desktop') {
        await expect(page.getByTestId('standby-panel').getByTestId('post-form')).toBeVisible();
        await expect(page.getByTestId('blocks')).toHaveCount(0);
      }
      // drag the pin with the mouse: the place and the check follow it
      const before = await page.getByTestId('post-place').innerText();
      const pin = page.locator('[data-post="crew"][data-people="2"]');
      const box = (await pin.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 90, { steps: 8 });
      await page.mouse.up();
      await expect(page.getByTestId('post-place')).not.toHaveText(before);
      await expect(form).toHaveCount(1);
      await page.getByTestId('people-count').focus();
      await page.keyboard.press('Enter');
      await expect(form).toBeHidden();

      // the icon: people symbol and 2, ringed in the spot-check colour; listed with its check
      await expect(page.locator('[data-post="crew"][data-people="2"]')).toHaveCount(1);
      await expect(page.getByTestId('group-row')).toHaveCount(3);
      const row = page.getByTestId('group-row').filter({ hasText: '2 people' });
      await expect(row.getByTestId('group-verdict')).toBeVisible();
      // no suggestion pins on the map, no old standby-post markers
      await expect(page.getByTestId('standby-map')).not.toContainText('Put a group here');
      await expect(page.getByTestId('standby-screen')).not.toContainText(/groups?/i);
      await page.screenshot({ path: `shots/standby-radio-${size.name}.png` });
      expect(errors).toEqual([]);
    });

    test('removing people is one click (bin, right-click on the pin, Delete key) and can be undone', async ({ page }) => {
      await open(page);
      const rows = page.getByTestId('group-row');
      // the bin on a row, then Undo
      await rows.first().getByTestId('post-delete').click();
      await expect(rows).toHaveCount(1);
      await expect(page.getByTestId('toast')).toContainText('Removed');
      await page.getByTestId('toast-action').click();
      await expect(rows).toHaveCount(2);
      // right-click on a pin (with a mouse; on a phone the bin does it)
      if (size.name === 'desktop') await page.locator('[data-post="crew"]').first().click({ button: 'right', force: true });
      else await rows.first().getByTestId('post-delete').click();
      await expect(rows).toHaveCount(1);
      // open the last one and press Delete
      await rows.first().click();
      await expect(page.getByTestId('post-form')).toBeVisible();
      await page.waitForTimeout(300); // a person doesn't press Delete in the same instant the form opens
      await page.keyboard.press('Delete');
      await expect(rows).toHaveCount(0);
      await expect(page.getByTestId('post-form')).toHaveCount(0);
    });

    test('a poor spot says so and offers a better one; a click on a track places the group (no pop-up)', async ({ page }) => {
      await open(page);
      // the demo estate is small: the A02 group alone covers all young bamboo. Stand both groups down.
      for (const left of [1, 0]) {
        await page.getByTestId('group-row').first().click();
        await page.getByTestId('post-remove').click();
        await expect(page.getByTestId('group-row')).toHaveCount(left);
      }
      await expect(page.getByTestId('group-row')).toHaveCount(0);
      // far east of the estate, no young bamboo within 1.5 km
      const ring = (DEMO_COMPARTMENTS.find((c) => c.code === 'DEMO-C05')!.geojson as GeoJSON.Polygon).coordinates[0];
      await page.getByTestId('find-comp-input').fill('C05');
      await page.getByTestId('find-comp-hit').first().click();
      await page.waitForTimeout(600);
      await page.getByTestId('standby-map').evaluate((el, [lo, la]) => (el as any).__map.setView([la, lo], 13, { animate: false }), [ring[1][0] + 0.03, ring[1][1]]);
      await clickAt(page, ring[1][0] + 0.03, ring[1][1]);
      console.log('far spot:', await page.getByTestId('spot-headline').innerText());
      await expect(page.getByTestId('spot-check')).toHaveAttribute('data-verdict', 'poor');
      await expect(page.getByTestId('spot-headline')).toContainText('No young bamboo within 1.5 km');
      await page.getByTestId('spot-better').click();
      await expect(page.getByTestId('spot-check')).toHaveAttribute('data-verdict', 'good');
      console.log('after move:', await page.getByTestId('spot-headline').innerText());
      await page.getByRole('button', { name: 'Close' }).click();

      // a click right on the Block B spur (a track along compartments): the form opens there, no track pop-up
      const road = DEMO_ROADS.find((r) => r.name === 'Block B spur')!.geojson.coordinates;
      const [lo, la] = [(road[0][0] + road[1][0]) / 2, (road[0][1] + road[1][1]) / 2];
      await page.getByTestId('standby-map').evaluate((el, [x, y]) => (el as any).__map.setView([y, x], 15, { animate: false }), [lo, la]);
      await clickAt(page, lo, la);
      await expect(page.getByTestId('post-form')).toBeVisible();
      await expect(page.locator('.leaflet-popup')).toHaveCount(0);
      // a second click moves the group instead of opening another form
      await clickAt(page, lo + 0.001, la);
      await expect(page.getByTestId('post-form')).toHaveCount(1);
    });
  });
}
