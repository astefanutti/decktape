import { test, expect } from '@playwright/test';
import { create } from '../plugins/inspire.js';

test('Inspire slides can be configured without the optional timer', async ({ page }) => {
  await page.setContent('<section class="slide">Untimed slide</section>');
  await create(page).configure();
  await expect(page.locator('.slide')).toBeVisible();
});

test('Inspire hides the timer when present', async ({ page }) => {
  await page.setContent('<div id="timer">Presentation timer</div>');
  const timer = page.locator('#timer');
  await expect(timer).toBeVisible();
  await create(page).configure();
  await expect(timer).toBeHidden();
});
