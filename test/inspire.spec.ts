import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { executable, expectTwoSlides, run } from './helpers';

const cases = [
  // The deck from #352 does not use the optional timer plugin
  { name: 'without the optional timer', query: '' },
  // The timer is created when the slideshow initializes, usually while the page loads
  { name: 'with the timer created while the page loads', query: '?timer' },
  // Or after the page has loaded, when plugins delay the initialization of the slideshow
  { name: 'with the timer created after the page has loaded', query: '?timer&delay=2000' },
];

for (const { name, query } of cases) {
  test(`inspire exports the deck ${name}`, async ({ page, baseURL }, testInfo) => {
    const filename = testInfo.outputPath('inspire.pdf');
    const { stdout } = await run(process.execPath, [executable, '--pause', '100',
      `${baseURL}/fixtures/inspire.html${query}`, filename]);
    expect(stripVTControlCharacters(stdout)).toContain('Inspire plugin activated');

    const buffer = await fs.readFile(filename);
    await expectTwoSlides(buffer);

    await page.route('**/inspire.pdf', route => route.fulfill({
      body: buffer,
      contentType: 'application/pdf',
    }));
    await page.goto('/show-pdf.html?file=inspire.pdf');
    await page.waitForFunction(() => typeof deck === 'object');

    // Render each PDF page and verify the slide shows through, i.e. the timer does not cover it
    for (const color of [[0, 0, 255], [0, 255, 0]]) {
      const center = await page.locator('#the-canvas').evaluate((canvas: HTMLCanvasElement) => {
        const context = canvas.getContext('2d')!;
        return Array.from(context.getImageData(
          Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1,
        ).data).slice(0, 3);
      });
      expect(center).toEqual(color);
      await page.evaluate(() => deck.nextPage());
    }
  });
}
