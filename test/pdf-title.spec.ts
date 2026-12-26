import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { exportPdf } from './helpers';

test('uses the presentation title as the PDF title', async ({}, testInfo) => {
  const filename = testInfo.outputPath('slides.pdf');
  await exportPdf(filename);

  const pdf = await PDFDocument.load(await fs.readFile(filename));
  expect(pdf.getTitle()).toBe('DeckTape image smoke test');
});

test('lets --pdf-title override the presentation title', async ({}, testInfo) => {
  const filename = testInfo.outputPath('slides.pdf');
  await exportPdf(filename, { args: ['--pdf-title', 'Custom title'] });

  const pdf = await PDFDocument.load(await fs.readFile(filename));
  expect(pdf.getTitle()).toBe('Custom title');
});
