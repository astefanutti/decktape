import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from 'pdf-lib';
import { exportPdf, expectTwoSlides } from './helpers';

// Intercepts PDFDocument.load in the DeckTape CLI process to rewrite each slide's PDF
// structure (e.g. turning direct dictionaries into indirect references like Moli's `2 0 R`)
// before DeckTape merges and deduplicates its resources.
async function rewriteSlidePdf(
  testInfo: { outputPath: (name: string) => string },
  transformBody: string,
) {
  const preload = testInfo.outputPath('rewrite-slide-pdf.mjs');
  const countFile = testInfo.outputPath('preload-count');
  await fs.mkdir(path.dirname(preload), { recursive: true });
  await fs.writeFile(preload, `
    import fs from 'node:fs';
    import { Font } from 'fonteditor-core';
    import { PDFDocument, PDFName } from 'pdf-lib';

    let count = 0;
    const load = PDFDocument.load.bind(PDFDocument);
    PDFDocument.load = async (...args) => {
      const pdf = await load(...args);
      const page = pdf.getPage(0);
      ${transformBody}
      count++;
      fs.writeFileSync(${JSON.stringify(countFile)}, String(count));
      return pdf;
    };
  `);
  return {
    nodeArgs: ['--import', pathToFileURL(preload).href],
    // Asserting the preload intercepted both slides, as the export would otherwise pass without it.
    expectIntercepted: async () => expect(await fs.readFile(countFile, 'utf8')).toBe('2'),
  };
}

function getFontFile2Ref(pdf: PDFDocument, pageIndex: number, fontKey: string): PDFRef | undefined {
  const resources = pdf.getPage(pageIndex).node.lookup(PDFName.Resources);
  const fonts = resources instanceof PDFDict ? resources.lookup(PDFName.Font) : undefined;
  const font = fonts instanceof PDFDict ? fonts.lookup(PDFName.of(fontKey)) : undefined;
  const descendants = font instanceof PDFDict ? font.lookup(PDFName.of('DescendantFonts')) : undefined;
  const descendant = descendants instanceof PDFArray ? descendants.lookup(0) : undefined;
  const descriptor = descendant instanceof PDFDict ? descendant.lookup(PDFName.of('FontDescriptor')) : undefined;
  const ref = descriptor instanceof PDFDict ? descriptor.get(PDFName.of('FontFile2')) : undefined;
  return ref instanceof PDFRef ? ref : undefined;
}

test('merges slides with indirect page Resources dictionaries', async ({}, testInfo) => {
  const filename = testInfo.outputPath('indirect-resources.pdf');
  const { nodeArgs, expectIntercepted } = await rewriteSlidePdf(testInfo, `
    const resources = page.node.lookup(PDFName.Resources);
    if (resources) {
      page.node.set(PDFName.Resources, pdf.context.register(resources));
    }
  `);

  await exportPdf(filename, { nodeArgs });

  await expectIntercepted();
  await expectTwoSlides(filename);
  const pdf = await PDFDocument.load(await fs.readFile(filename));
  for (const page of pdf.getPages()) {
    const resources = page.node.lookup(PDFName.Resources);
    expect(resources).toBeInstanceOf(PDFDict);
    expect((resources as PDFDict).lookup(PDFName.Font)).toBeInstanceOf(PDFDict);
  }
});

test('resolves indirect XObject, Font, and DescendantFonts references and deduplicates resources',
  async ({}, testInfo) => {
    const filename = testInfo.outputPath('indirect-subdicts.pdf');
    const { nodeArgs, expectIntercepted } = await rewriteSlidePdf(testInfo, `
      const resources = page.node.lookup(PDFName.Resources);
      const imageRef = pdf.context.register(pdf.context.stream(new Uint8Array([1, 2, 3, 4]), {
        Type: 'XObject',
        Subtype: pdf.context.register(PDFName.of('Image')),
        Width: 1,
        Height: 1,
        BitsPerComponent: 8,
        ColorSpace: 'DeviceGray',
      }));
      const xObjects = resources.lookup(PDFName.XObject) ?? pdf.context.obj({});
      xObjects.set(PDFName.of('ImDup'), imageRef);
      resources.set(PDFName.XObject, pdf.context.register(xObjects));

      const ttfBytes = new Uint8Array(Font.create().write({ type: 'ttf', hinting: true }));
      const fontFileRef = pdf.context.register(pdf.context.flateStream(ttfBytes));
      const descriptorRef = pdf.context.register(pdf.context.obj({
        Type: 'FontDescriptor',
        FontName: pdf.context.register(PDFName.of('SyntheticTestFont')),
        FontFile2: fontFileRef,
      }));
      const cidFontRef = pdf.context.register(pdf.context.obj({
        Type: 'Font',
        Subtype: pdf.context.register(PDFName.of('CIDFontType2')),
        BaseFont: 'SyntheticTestFont',
        FontDescriptor: descriptorRef,
      }));
      const descendantsRef = pdf.context.register(pdf.context.obj([cidFontRef]));
      const type0FontRef = pdf.context.register(pdf.context.obj({
        Type: 'Font',
        Subtype: pdf.context.register(PDFName.of('Type0')),
        BaseFont: 'SyntheticTestFont',
        Encoding: 'Identity-H',
        DescendantFonts: descendantsRef,
      }));

      const fonts = resources.lookup(PDFName.Font) ?? pdf.context.obj({});
      fonts.set(PDFName.of('FSynthetic'), type0FontRef);
      resources.set(PDFName.Font, pdf.context.register(fonts));
      page.node.set(PDFName.Resources, pdf.context.register(resources));
    `);

    await exportPdf(filename, { nodeArgs });

    await expectIntercepted();
    const pdf = await PDFDocument.load(await fs.readFile(filename));
    expect(pdf.getPageCount()).toBe(2);

    const imageRefs = [0, 1].map(i => {
      const res = pdf.getPage(i).node.lookup(PDFName.Resources) as PDFDict;
      const xObj = res.lookup(PDFName.XObject) as PDFDict;
      return xObj.get(PDFName.of('ImDup'));
    });
    expect(imageRefs[0]).toBeInstanceOf(PDFRef);
    expect(imageRefs[1]).toBe(imageRefs[0]);

    // The duplicate image stream from the second slide must have been deleted.
    const imageStreams = pdf.context.enumerateIndirectObjects().filter(([, obj]) =>
      obj instanceof PDFStream && obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
    expect(imageStreams).toHaveLength(1);

    // The synthetic Type0 font stream must have been consolidated across both slides.
    const font0 = getFontFile2Ref(pdf, 0, 'FSynthetic');
    const font1 = getFontFile2Ref(pdf, 1, 'FSynthetic');
    expect(font0).toBeInstanceOf(PDFRef);
    expect(font1).toBe(font0);
    expect(pdf.context.lookup(font0)).toBeInstanceOf(PDFStream);
  });

test('handles Form XObjects with indirect, missing, and shared Resources', async ({}, testInfo) => {
  const filename = testInfo.outputPath('form-xobjects.pdf');
  const { nodeArgs, expectIntercepted } = await rewriteSlidePdf(testInfo, `
    const resources = page.node.lookup(PDFName.Resources);
    const resourcesRef = pdf.context.register(resources);
    page.node.set(PDFName.Resources, resourcesRef);

    const nestedImageRef = pdf.context.register(pdf.context.stream(new Uint8Array([9, 8, 7, 6]), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 1,
      Height: 1,
      BitsPerComponent: 8,
      ColorSpace: 'DeviceGray',
    }));
    const nestedXObjectsRef = pdf.context.register(pdf.context.obj({ ImNested: nestedImageRef }));
    const nestedResourcesRef = pdf.context.register(pdf.context.obj({ XObject: nestedXObjectsRef }));
    const formWithIndirectResources = pdf.context.register(pdf.context.stream(new Uint8Array([]), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 10, 10],
      Resources: nestedResourcesRef,
    }));
    const formWithoutResources = pdf.context.register(pdf.context.stream(new Uint8Array([]), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 10, 10],
    }));
    const formSharingPageResources = pdf.context.register(pdf.context.stream(new Uint8Array([]), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 10, 10],
      Resources: resourcesRef,
    }));

    const xObjects = resources.lookup(PDFName.XObject) ?? pdf.context.obj({});
    xObjects.set(PDFName.of('FmIndirect'), formWithIndirectResources);
    xObjects.set(PDFName.of('FmEmpty'), formWithoutResources);
    xObjects.set(PDFName.of('FmShared'), formSharingPageResources);
    resources.set(PDFName.XObject, pdf.context.register(xObjects));
  `);

  await exportPdf(filename, { nodeArgs });

  await expectIntercepted();
  const pdf = await PDFDocument.load(await fs.readFile(filename));
  expect(pdf.getPageCount()).toBe(2);

  const nestedRefs = [0, 1].map(i => {
    const res = pdf.getPage(i).node.lookup(PDFName.Resources) as PDFDict;
    const xObj = res.lookup(PDFName.XObject) as PDFDict;
    const form = xObj.lookup(PDFName.of('FmIndirect')) as PDFStream;
    const formRes = form.dict.lookup(PDFName.Resources) as PDFDict;
    const formXObj = formRes.lookup(PDFName.XObject) as PDFDict;
    return formXObj.get(PDFName.of('ImNested'));
  });
  expect(nestedRefs[0]).toBeInstanceOf(PDFRef);
  expect(nestedRefs[1]).toBe(nestedRefs[0]);

  const imageStreams = pdf.context.enumerateIndirectObjects().filter(([, obj]) =>
    obj instanceof PDFStream && obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  expect(imageStreams).toHaveLength(1);
});

test('handles slides without a Resources dictionary', async ({}, testInfo) => {
  const filename = testInfo.outputPath('missing-resources.pdf');
  const { nodeArgs, expectIntercepted } = await rewriteSlidePdf(testInfo, `
    page.node.delete(PDFName.Resources);
  `);

  await exportPdf(filename, { nodeArgs });

  await expectIntercepted();
  await expectTwoSlides(filename);
});
