import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import {
  analyzeAmazonPdf,
  pairLabelsWithInvoices,
  parseDescriptionDetails,
  groupItemsIntoRows,
} from '../src/parser.js';
import {
  PAGE_4X6,
  buildCropped4x6Pdf,
  computeCropBox,
  sanitizeWinAnsi,
  sortOrders,
} from '../src/cropper.js';
import { createSampleAmazonPdf } from '../src/sample-pdf.js';

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const deps = { PDFDocument, StandardFonts, rgb };
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const standardFontDataUrl =
  path.resolve(__dirname, '../vendor/standard_fonts').replace(/\\/g, '/') + '/';

test('parseDescriptionDetails extracts title, ASIN, SKU, and strips HSN', () => {
  const res = parseDescriptionDetails(
    'Pintola All Natural Peanut Butter (1 kg) | B06XFSSDNH ( SKU_PINTOLA_1KG ) HSN:2008'
  );
  assert.equal(res.asin, 'B06XFSSDNH');
  assert.equal(res.sku, 'SKU_PINTOLA_1KG');
  assert.equal(res.title, 'Pintola All Natural Peanut Butter (1 kg)');

  const res2 = parseDescriptionDetails('USB Cable Pack SKU: CAB-2M-BLK');
  assert.equal(res2.sku, 'CAB-2M-BLK');
  assert.equal(res2.title, 'USB Cable Pack');
});

test('sanitizeWinAnsi safely handles Rupee and smart punctuation', () => {
  const clean = sanitizeWinAnsi('Desk Lamp ₹1,299 — “Pro” Edition • 2026');
  assert.equal(clean, 'Desk Lamp Rs.1,299 - "Pro" Edition * 2026');
});

test('end-to-end sample PDF removes billing pages, crops to 4x6, and stamps SKU/Qty/Title', async () => {
  const sampleBytes = await createSampleAmazonPdf(deps);
  const pages = await analyzeAmazonPdf(sampleBytes, pdfjsLib, { standardFontDataUrl });

  // Sample has 5 pages: [L1, I1, L2, I2, Combined3]
  assert.equal(pages.length, 5);
  assert.equal(pages[0].type, 'label');
  assert.equal(pages[1].type, 'invoice');
  assert.equal(pages[2].type, 'label');
  assert.equal(pages[3].type, 'invoice');
  assert.equal(pages[4].type, 'combined');

  const paired = pairLabelsWithInvoices(pages);
  assert.equal(paired.stats.labelCount, 3);
  assert.equal(paired.stats.billingPagesRemoved, 2);
  assert.equal(paired.stats.combinedPages, 1);
  assert.equal(paired.stats.totalUnits, 7); // 1 + (3 + 2) + 1

  assert.equal(paired.orders[0].items[0].sku, 'NB-BLK-01');
  assert.equal(paired.orders[0].items[0].qty, 1);
  assert.equal(paired.orders[1].items.length, 2);
  assert.equal(paired.orders[1].items[0].sku, 'USBC-100W-2M');
  assert.equal(paired.orders[1].items[0].qty, 3);
  assert.equal(paired.orders[1].items[1].sku, 'CASE-IP15-CLR');
  assert.equal(paired.orders[1].items[1].qty, 2);
  assert.equal(paired.orders[2].items[0].sku, 'LED-DESK-PRO');
  assert.equal(paired.orders[2].items[0].qty, 1);

  const outBytes = await buildCropped4x6Pdf(
    sampleBytes,
    paired.orders,
    {
      showSku: true,
      showQty: true,
      showTitle: true,
      highlightMultiQty: true,
      maxTitleLines: 2,
      cropMode: 'auto',
    },
    deps
  );

  // Verify output PDF structure via pdf-lib
  const outDoc = await PDFDocument.load(outBytes);
  assert.equal(outDoc.getPageCount(), 3);

  for (const page of outDoc.getPages()) {
    const { width, height } = page.getSize();
    assert.equal(width, PAGE_4X6.width);
    assert.equal(height, PAGE_4X6.height);
  }

  // Verify extracted text on generated 4x6 pages using pdfjs-dist
  const outPdfJs = await pdfjsLib.getDocument({
    data: new Uint8Array(outBytes),
    standardFontDataUrl,
  }).promise;
  assert.equal(outPdfJs.numPages, 3);

  const pageTexts = [];
  for (let p = 1; p <= 3; p++) {
    const page = await outPdfJs.getPage(p);
    const tc = await page.getTextContent();
    const rows = groupItemsIntoRows(tc.items);
    pageTexts.push(rows.map((r) => r.text).join('\n'));
  }

  // Separate billing/invoice pages (pages 1 & 2) must be completely absent
  for (const idx of [0, 1]) {
    assert.equal(/Tax Invoice/i.test(pageTexts[idx]), false);
    assert.equal(/Original for Recipient/i.test(pageTexts[idx]), false);
    assert.equal(/Shipping Charges/i.test(pageTexts[idx]), false);
  }

  // Combined page (order 3) must crop strictly above the invoice heading
  const combinedCrop = computeCropBox(paired.orders[2], { cropMode: 'auto' });
  assert.ok(
    combinedCrop.bottom >= paired.orders[2].invoiceTopY,
    `Expected crop bottom (${combinedCrop.bottom}) >= invoiceTopY (${paired.orders[2].invoiceTopY})`
  );

  // Page 1 assertions
  assert.match(pageTexts[0], /SKU:\s*NB-BLK-01/);
  assert.match(pageTexts[0], /QTY:\s*1/);
  assert.match(pageTexts[0], /Wireless Bluetooth Neckband Earphones/);

  // Page 2 assertions (multi-item + multi-qty)
  assert.match(pageTexts[1], /MULTI-ITEM ORDER \(2 SKUs, 5 UNITS\)/);
  assert.match(pageTexts[1], /SKU:\s*USBC-100W-2M/);
  assert.match(pageTexts[1], /QTY:\s*3/);
  assert.match(pageTexts[1], /SKU:\s*CASE-IP15-CLR/);
  assert.match(pageTexts[1], /QTY:\s*2/);

  // Page 3 assertions (combined page cropped above invoice)
  assert.match(pageTexts[2], /SKU:\s*LED-DESK-PRO/);
  assert.match(pageTexts[2], /QTY:\s*1/);
  assert.match(pageTexts[2], /Foldable LED Desk Lamp/);
});

test('sortOrders sorts correctly by SKU and quantity', () => {
  const orders = [
    { labelIndex: 0, items: [{ sku: 'Z-SKU', qty: 1 }] },
    { labelIndex: 1, items: [{ sku: 'A-SKU', qty: 4 }] },
    { labelIndex: 2, items: [{ sku: 'M-SKU', qty: 2 }] },
  ];

  const bySku = sortOrders(orders, 'sku');
  assert.deepEqual(
    bySku.map((o) => o.items[0].sku),
    ['A-SKU', 'M-SKU', 'Z-SKU']
  );

  const byQty = sortOrders(orders, 'qty-desc');
  assert.deepEqual(
    byQty.map((o) => o.items[0].qty),
    [4, 2, 1]
  );
});

test('buildCropped4x6Pdf handles Unicode titles and toggled-off fields without error', async () => {
  const sampleBytes = await createSampleAmazonPdf(deps);
  const pages = await analyzeAmazonPdf(sampleBytes, pdfjsLib, { standardFontDataUrl });
  const paired = pairLabelsWithInvoices(pages);

  paired.orders[0].items[0].title = 'Premium Tea ₹499 — “Gold” Blend • 500g';

  const outBytes = await buildCropped4x6Pdf(
    sampleBytes,
    paired.orders,
    { showSku: true, showQty: true, showTitle: false },
    deps
  );
  const outDoc = await PDFDocument.load(outBytes);
  assert.equal(outDoc.getPageCount(), 3);
});
