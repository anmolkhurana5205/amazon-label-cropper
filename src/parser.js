/**
 * Amazon India Shipping Label & Tax Invoice Parser
 * Classifies pages (including rasterized/image-only shipping labels),
 * detects shipping label content bounds, and extracts SKU, ASIN,
 * Quantity, and Listing Title from paired Tax Invoice pages.
 */

const ORDER_ID_REGEX = /\b(\d{3}-\d{7}-\d{7})\b/;
const ASIN_REGEX = /\b(B0[A-Z0-9]{8})\b/i;

const INVOICE_MARKERS = [
  'tax invoice',
  'bill of supply',
  'cash memo',
  'invoice number',
  'invoice details',
  'whether tax is payable under reverse charge',
  'authorized signatory',
  'for amazon seller services',
  'place of supply',
];

const LABEL_MARKERS = [
  'ship to',
  'awb',
  'easy ship',
  'self ship',
  'ats',
  'order id',
  'tracking id',
  'sold by',
  'return address',
  'surface',
  'standard',
  'cod',
  'prepaid',
  'if undelivered',
];

const NON_PRODUCT_TITLES = [
  /^shipping\s*charges?$/i,
  /^delivery\s*charges?$/i,
  /^gift\s*wrap/i,
  /^cod\s*(fee|charges?)/i,
  /^handling\s*(fee|charges?)/i,
  /^promotion/i,
  /^discount/i,
  /^total\b/i,
  /^sub\s*total/i,
];

function multiplyMatrices(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function transformPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function expandBox(box, minX, minY, maxX, maxY) {
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return box;
  }
  const x0 = Math.min(minX, maxX);
  const y0 = Math.min(minY, maxY);
  const x1 = Math.max(minX, maxX);
  const y1 = Math.max(minY, maxY);
  if (!box) {
    return { minX: x0, minY: y0, maxX: x1, maxY: y1 };
  }
  return {
    minX: Math.min(box.minX, x0),
    minY: Math.min(box.minY, y0),
    maxX: Math.max(box.maxX, x1),
    maxY: Math.max(box.maxY, y1),
  };
}

/**
 * Group pdf.js text items into visual rows sorted top-to-bottom, left-to-right.
 */
export function groupItemsIntoRows(items, yTolerance = 3.5) {
  const normalized = items
    .filter((item) => item && typeof item.str === 'string' && item.str.trim().length > 0)
    .map((item) => {
      const tx = item.transform || [1, 0, 0, 1, 0, 0];
      const height = Math.max(Math.abs(item.height || tx[3] || 9), 4);
      const width = Math.max(item.width || item.str.length * (height * 0.45), 1);
      return {
        str: item.str,
        x: tx[4],
        y: tx[5],
        width,
        height,
      };
    })
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const rows = [];
  for (const item of normalized) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow.y - item.y) <= yTolerance) {
      lastRow.items.push(item);
      lastRow.y =
        (lastRow.y * (lastRow.items.length - 1) + item.y) / lastRow.items.length;
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    row.text = joinRowItems(row.items);
  }
  return rows;
}

function joinRowItems(items) {
  let out = '';
  let prevEnd = null;
  for (const item of items) {
    const trimmed = item.str.trim();
    if (!trimmed) continue;
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > 2.5 && !out.endsWith(' ')) {
        out += ' ';
      }
    }
    out += trimmed;
    prevEnd = item.x + item.width;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Compute tight bounding box of painted graphics, images, and text on a page,
 * optionally restricted above minAllowedY (used for combined label+invoice pages).
 * Returns null if the page has zero text and zero painted graphics/images.
 */
async function detectLabelContentBox(
  pdfJsPage,
  pageWidth,
  pageHeight,
  rows,
  opsMap,
  minAllowedY = 0
) {
  let box = null;

  for (const row of rows) {
    if (row.y < minAllowedY) continue;
    for (const item of row.items) {
      const x0 = Math.max(0, item.x);
      const y0 = Math.max(minAllowedY, item.y - item.height * 0.25);
      const x1 = Math.min(pageWidth, item.x + item.width);
      const y1 = Math.min(pageHeight, item.y + item.height * 1.05);
      if (x1 > x0 && y1 > y0) {
        box = expandBox(box, x0, y0, x1, y1);
      }
    }
  }

  try {
    const opList = await pdfJsPage.getOperatorList();
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];

    const paintImageOps = new Set(
      [
        opsMap.paintImageXObject,
        opsMap.paintInlineImageXObject,
        opsMap.paintImageMaskXObject,
        opsMap.paintImageXObjectRepeat,
        opsMap.paintImageMaskXObjectRepeat,
      ].filter((v) => v !== undefined)
    );

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === opsMap.save) {
        stack.push(ctm.slice());
      } else if (fn === opsMap.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === opsMap.paintFormXObjectBegin) {
        stack.push(ctm.slice());
        if (Array.isArray(args) && args[0] && args[0].length >= 6) {
          ctm = multiplyMatrices(ctm, args[0]);
        }
      } else if (fn === opsMap.paintFormXObjectEnd) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === opsMap.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrices(ctm, args);
      } else if (fn === opsMap.constructPath && Array.isArray(args)) {
        const drawOp = args[0];
        const minMax = args[2];
        if (drawOp === opsMap.endPath || !minMax) continue;

        const corners = [
          transformPoint(ctm, minMax[0], minMax[1]),
          transformPoint(ctm, minMax[2], minMax[1]),
          transformPoint(ctm, minMax[0], minMax[3]),
          transformPoint(ctm, minMax[2], minMax[3]),
        ];
        const xs = corners.map((p) => p[0]);
        const ys = corners.map((p) => p[1]);
        const x0 = Math.max(0, Math.min(...xs));
        const y0 = Math.max(0, Math.min(...ys));
        const x1 = Math.min(pageWidth, Math.max(...xs));
        const y1 = Math.min(pageHeight, Math.max(...ys));
        const w = x1 - x0;
        const h = y1 - y0;

        // Ignore full-page white background/clip rectangles
        const isFullPageBg = w >= pageWidth * 0.93 && h >= pageHeight * 0.93;
        if (!isFullPageBg && w > 0.5 && h > 0.5 && y1 > minAllowedY) {
          box = expandBox(box, x0, Math.max(minAllowedY, y0), x1, y1);
        }
      } else if (paintImageOps.has(fn)) {
        const corners = [
          transformPoint(ctm, 0, 0),
          transformPoint(ctm, 1, 0),
          transformPoint(ctm, 0, 1),
          transformPoint(ctm, 1, 1),
        ];
        const xs = corners.map((p) => p[0]);
        const ys = corners.map((p) => p[1]);
        const x0 = Math.max(0, Math.min(...xs));
        const y0 = Math.max(0, Math.min(...ys));
        const x1 = Math.min(pageWidth, Math.max(...xs));
        const y1 = Math.min(pageHeight, Math.max(...ys));
        const w = x1 - x0;
        const h = y1 - y0;

        // Rasterized shipping label images can occupy almost the entire page
        if (w > 4 && h > 4 && y1 > minAllowedY) {
          box = expandBox(box, x0, Math.max(minAllowedY, y0), x1, y1);
        }
      }
    }
  } catch {
    // Fallback gracefully to text-only box if operator list fails
  }

  if (!box) {
    return null;
  }

  return {
    x: box.minX,
    y: box.minY,
    width: Math.max(10, box.maxX - box.minX),
    height: Math.max(10, box.maxY - box.minY),
  };
}

/**
 * Clean product title and extract ASIN + SKU from an Amazon India description block.
 * Handles product titles that themselves contain "|" characters before "| <ASIN> ( <SKU> )".
 */
export function parseDescriptionDetails(rawDesc) {
  let desc = (rawDesc || '').replace(/\s+/g, ' ').trim();
  // Strip HSN code suffixes
  desc = desc.replace(/\bHSN\s*[:\-]?\s*\d{4,8}\b/gi, ' ').replace(/\s+/g, ' ').trim();

  let title = desc;
  let asin = '';
  let sku = '';

  // Match the final "| <ASIN> ( <SKU> )" (allowing earlier "|" inside product titles)
  const asinSkuMatches = [
    ...desc.matchAll(/\|\s*([A-Z0-9]{10})\s*\(\s*([^)]+?)\s*\)/gi),
  ];
  if (asinSkuMatches.length > 0) {
    const last = asinSkuMatches[asinSkuMatches.length - 1];
    asin = last[1].trim().toUpperCase();
    sku = last[2].trim();
    title = `${desc.slice(0, last.index)} ${desc.slice(last.index + last[0].length)}`.trim();
  } else {
    // Variant without "|" before "<ASIN> (<SKU>)"
    const bareAsinSku = desc.match(/\b(B0[A-Z0-9]{8})\s*\(\s*([^)]+?)\s*\)/i);
    if (bareAsinSku) {
      asin = bareAsinSku[1].trim().toUpperCase();
      sku = bareAsinSku[2].trim();
      title = `${desc.slice(0, bareAsinSku.index)} ${desc.slice(bareAsinSku.index + bareAsinSku[0].length)}`.trim();
    } else {
      // Variant "| ( <SKU> )" without ASIN
      const pipeParen = desc.match(/\|\s*\(\s*([^)]+?)\s*\)/);
      if (pipeParen) {
        sku = pipeParen[1].trim();
        title = `${desc.slice(0, pipeParen.index)} ${desc.slice(pipeParen.index + pipeParen[0].length)}`.trim();
      } else {
        // Explicit "SKU: XXX"
        const explicitSku = desc.match(/\bSKU\s*[:\-]\s*([A-Za-z0-9._\-\/]+)\b/i);
        if (explicitSku) {
          sku = explicitSku[1].trim();
          title = desc.replace(explicitSku[0], '').trim();
        } else {
          const trailingSku = desc.match(/^(.*?)\s*\(\s*([A-Za-z0-9._\-\/]{2,40})\s*\)\s*$/);
          if (trailingSku && /[0-9\-_]/.test(trailingSku[2])) {
            title = trailingSku[1].trim();
            sku = trailingSku[2].trim();
          }
        }
      }
    }
  }

  if (!asin) {
    const asinFound = desc.match(ASIN_REGEX);
    if (asinFound) {
      asin = asinFound[1].toUpperCase();
    }
  }

  title = title.replace(/[\|\-–—:,;\s]+$/, '').replace(/\s+/g, ' ').trim();

  return { title, asin, sku };
}

function isNonProductDescription(text) {
  const cleaned = (text || '').trim();
  if (!cleaned) return true;
  return NON_PRODUCT_TITLES.some((re) => re.test(cleaned));
}

/**
 * Locate the invoice table header block (Amazon headers often span 2-3 tight rows:
 * e.g. "Sl. / Unit / Net / Tax / Total", "Description / Qty", "No / Price / Amount...").
 */
function findInvoiceTableHeader(rows) {
  for (let i = 0; i < rows.length; i++) {
    // Multi-line table headers sit tightly spaced (<= 9pt line gap, <= 16pt total span)
    // and never contain serial numbers or currency amounts.
    if (/₹|Rs\./i.test(rows[i].text)) continue;

    const windowItems = [];
    let endIdx = i;
    for (let j = i; j < Math.min(rows.length, i + 3); j++) {
      if (j > i) {
        if (rows[j - 1].y - rows[j].y > 9 || rows[i].y - rows[j].y > 16) break;
        if (/₹|Rs\./i.test(rows[j].text) || /^\d{1,3}\b/.test(rows[j].text)) break;
      }
      windowItems.push(...rows[j].items);
      endIdx = j;
    }

    const combined = windowItems.map((it) => it.str.trim()).join(' ').toLowerCase();
    if (
      combined.includes('description') &&
      (combined.includes('qty') || combined.includes('unit') || combined.includes('total'))
    ) {
      return { startIdx: i, endIdx, items: windowItems };
    }
  }
  return null;
}

/**
 * Extract integer Qty from the Unit Price / Qty / Net Amount region of a table row.
 * Handles both separate Qty tokens ("₹171.43", "1") and merged pdf.js tokens ("₹94.28 6").
 */
function extractQtyFromRow(row, qtyMinX, qtyMaxX, descMaxX, netAmountMinX) {
  // 1. Direct token in Qty column
  if (qtyMinX !== null && qtyMaxX !== null) {
    const qtyItems = row.items.filter((it) => {
      const mid = it.x + it.width * 0.5;
      return mid >= qtyMinX && mid <= qtyMaxX;
    });
    const exactInt = qtyItems.map((it) => it.str.trim()).join('');
    if (/^\d{1,4}$/.test(exactInt)) {
      return parseInt(exactInt, 10);
    }
  }

  // 2. Merged token overlapping Unit Price & Qty (e.g. "₹94.28 6" before Net Amount)
  const zoneEnd = netAmountMinX || (qtyMaxX ? qtyMaxX + 12 : descMaxX + 90);
  const priceQtyItems = row.items.filter(
    (it) => it.x > descMaxX - 2 && it.x < zoneEnd
  );
  const zoneText = priceQtyItems.map((it) => it.str.trim()).join(' ');
  const mergedMatch = zoneText.match(/(?:₹|Rs\.?|INR)?\s*[\d,]+\.\d{2}\s+(\d{1,4})\b/i);
  if (mergedMatch) {
    return parseInt(mergedMatch[1], 10);
  }

  // 3. Standalone integer token in the zone
  const tokens = zoneText.split(/\s+/);
  for (const tok of tokens) {
    if (/^\d{1,3}$/.test(tok)) {
      return parseInt(tok, 10);
    }
  }

  return null;
}

/**
 * Parse line items from visual rows of an Amazon India Tax Invoice section.
 */
export function parseInvoiceLineItems(rows) {
  const header = findInvoiceTableHeader(rows);
  if (!header) {
    return parseInvoiceLineItemsFallback(rows);
  }

  const headerItems = [...header.items].sort((a, b) => a.x - b.x);
  const findHeaderItem = (pattern) =>
    headerItems.find((it) => pattern.test(it.str.trim()));

  const slHeader = findHeaderItem(/^sl\.?$/i) || findHeaderItem(/^no\.?$/i);
  const descHeader = findHeaderItem(/description/i);
  const unitHeader = findHeaderItem(/^unit$/i) || findHeaderItem(/^price$/i);
  const discountHeader = findHeaderItem(/discount/i);
  const qtyHeader = findHeaderItem(/^qty\.?$/i) || findHeaderItem(/quantity/i);
  const netHeader = findHeaderItem(/^net$/i) || findHeaderItem(/net\s*amount/i);
  const taxHeader = findHeaderItem(/^tax$/i);

  const descMinX = descHeader
    ? descHeader.x - 8
    : slHeader
      ? slHeader.x + slHeader.width + 4
      : 50;

  const postDescHeaders = [unitHeader, discountHeader, qtyHeader, netHeader, taxHeader]
    .filter(Boolean)
    .sort((a, b) => a.x - b.x);

  const descMaxX =
    postDescHeaders.length > 0 ? postDescHeaders[0].x - 6 : descMinX + 275;

  const slMaxX = descHeader ? descHeader.x - 4 : descMinX;

  let qtyMinX = null;
  let qtyMaxX = null;
  if (qtyHeader) {
    qtyMinX = qtyHeader.x - 10;
    qtyMaxX = qtyHeader.x + qtyHeader.width + 10;
  }
  const netAmountMinX = netHeader ? netHeader.x - 6 : null;

  const items = [];
  let currentBlock = null;

  const flushBlock = () => {
    if (!currentBlock) return;
    const rawDesc = currentBlock.descParts.join(' ').replace(/\s+/g, ' ').trim();
    if (rawDesc && !isNonProductDescription(rawDesc)) {
      const parsed = parseDescriptionDetails(rawDesc);
      if (parsed.sku || parsed.asin || parsed.title.length > 2) {
        items.push({
          title: parsed.title || parsed.sku || 'Amazon Item',
          asin: parsed.asin,
          sku: parsed.sku || parsed.asin || '',
          qty: currentBlock.qty > 0 ? currentBlock.qty : 1,
        });
      }
    }
    currentBlock = null;
  };

  for (let i = header.endIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    const rowLower = row.text.toLowerCase();

    if (
      /^total\s*:/i.test(row.text) ||
      rowLower.startsWith('amount in words') ||
      rowLower.startsWith('whether tax is payable') ||
      rowLower.startsWith('authorized signatory')
    ) {
      flushBlock();
      break;
    }

    const slTokens = row.items
      .filter((it) => it.x + it.width * 0.5 < slMaxX)
      .map((it) => it.str.trim())
      .join('');
    const isNewSerial = /^\d{1,3}\.?$/.test(slTokens);

    const descText = row.items
      .filter((it) => {
        const mid = it.x + it.width * 0.2;
        return mid >= descMinX && it.x < descMaxX;
      })
      .map((it) => it.str.trim())
      .filter(Boolean)
      .join(' ');

    const rowQty = extractQtyFromRow(row, qtyMinX, qtyMaxX, descMaxX, netAmountMinX);

    if (isNewSerial) {
      flushBlock();
      currentBlock = {
        descParts: descText ? [descText] : [],
        qty: rowQty ?? 1,
      };
    } else if (currentBlock) {
      if (descText) {
        if (isNonProductDescription(descText) && currentBlock.descParts.length > 0) {
          flushBlock();
          continue;
        }
        currentBlock.descParts.push(descText);
      }
      if (rowQty !== null && currentBlock.qty === 1) {
        currentBlock.qty = rowQty;
      }
    } else if (descText && !isNonProductDescription(descText)) {
      currentBlock = {
        descParts: [descText],
        qty: rowQty ?? 1,
      };
    }
  }

  flushBlock();
  return items.length > 0 ? items : parseInvoiceLineItemsFallback(rows);
}

function parseInvoiceLineItemsFallback(rows) {
  const fullText = rows.map((r) => r.text).join('\n');
  const items = [];
  const lines = fullText.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\|\s*[A-Z0-9]{10}\s*\([^)]+\)/i.test(line) || /\bSKU\s*[:\-]/i.test(line)) {
      const prev =
        i > 0 && !/description|sl\.?\s*no|invoice/i.test(lines[i - 1]) ? lines[i - 1] : '';
      const combined = `${prev} ${line}`.trim();
      const parsed = parseDescriptionDetails(combined);
      const qtyMatch =
        combined.match(/(?:₹|Rs\.?|INR)\s*[\d,]+\.\d{2}\s+(\d{1,3})\b/i) ||
        line.match(/(?:Qty|Quantity)\s*[:\-]?\s*(\d{1,3})/i);
      const qty = qtyMatch ? parseInt(qtyMatch[1], 10) : 1;
      if ((parsed.sku || parsed.asin) && !isNonProductDescription(parsed.title)) {
        items.push({
          title: parsed.title || parsed.sku,
          asin: parsed.asin,
          sku: parsed.sku || parsed.asin,
          qty: qty > 0 ? qty : 1,
        });
      }
    }
  }
  return items;
}

/**
 * Inspect all pages in a PDF and classify them as label, invoice, combined, or blank.
 */
export async function analyzeAmazonPdf(pdfBytes, pdfjsLib, options = {}) {
  const docParams = {
    data: new Uint8Array(pdfBytes),
    isEvalSupported: false,
  };
  if (options.standardFontDataUrl) {
    docParams.standardFontDataUrl = options.standardFontDataUrl;
  }
  const loadingTask = pdfjsLib.getDocument(docParams);
  const pdfJsDoc = await loadingTask.promise;
  const numPages = pdfJsDoc.numPages;
  const pages = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdfJsDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const pageWidth = viewport.width;
    const pageHeight = viewport.height;
    const textContent = await page.getTextContent();
    const rows = groupItemsIntoRows(textContent.items);
    const fullText = rows.map((r) => r.text).join('\n');
    const lowerText = fullText.toLowerCase();

    const invoiceHits = INVOICE_MARKERS.filter((m) => lowerText.includes(m)).length;
    const labelHits = LABEL_MARKERS.filter((m) => lowerText.includes(m)).length;

    const invoiceHeadingRow = rows.find((r) =>
      /tax\s*invoice|bill\s*of\s*supply|cash\s*memo/i.test(r.text)
    );

    const orderMatch = fullText.match(ORDER_ID_REGEX);
    const orderId = orderMatch ? orderMatch[1] : '';

    let type = 'label';
    let invoiceTopY = null;
    let contentBox = null;

    if (rows.length === 0) {
      // Real Amazon Seller Central shipping labels are often pure raster images (0 text items)
      contentBox = await detectLabelContentBox(
        page,
        pageWidth,
        pageHeight,
        rows,
        pdfjsLib.OPS,
        0
      );
      type = contentBox ? 'label' : 'blank';
    } else if (
      invoiceHeadingRow &&
      invoiceHeadingRow.y < pageHeight * 0.68 &&
      labelHits >= 1 &&
      rows.some((r) => r.y > invoiceHeadingRow.y + 40)
    ) {
      type = 'combined';
      invoiceTopY = invoiceHeadingRow.y + 16;
    } else if (invoiceHits >= 2 || (invoiceHeadingRow && invoiceHeadingRow.y >= pageHeight * 0.68)) {
      type = 'invoice';
    } else if (invoiceHits === 1 && labelHits === 0) {
      type = 'invoice';
    }

    let items = [];
    if (type === 'invoice') {
      items = parseInvoiceLineItems(rows);
    } else if (type === 'combined') {
      const invoiceRows = rows.filter((r) => r.y <= invoiceTopY + 5);
      items = parseInvoiceLineItems(invoiceRows);
    }

    if ((type === 'label' || type === 'combined') && !contentBox) {
      const minAllowedY = type === 'combined' ? invoiceTopY : 0;
      contentBox = await detectLabelContentBox(
        page,
        pageWidth,
        pageHeight,
        rows,
        pdfjsLib.OPS,
        minAllowedY
      );
    }

    pages.push({
      pageIndex: pageNum - 1,
      pageNumber: pageNum,
      pageWidth,
      pageHeight,
      type,
      orderId,
      invoiceTopY,
      contentBox,
      items,
    });
  }

  return pages;
}

/**
 * Pair each shipping label page with its corresponding Tax Invoice items
 * and drop all billing/invoice pages.
 */
export function pairLabelsWithInvoices(pages) {
  const orders = [];
  const claimedInvoiceIndices = new Set();

  const invoicesByOrderId = new Map();
  for (const p of pages) {
    if (p.type === 'invoice' && p.orderId) {
      if (!invoicesByOrderId.has(p.orderId)) {
        invoicesByOrderId.set(p.orderId, []);
      }
      invoicesByOrderId.get(p.orderId).push(p);
    }
  }

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (p.type !== 'label' && p.type !== 'combined') continue;

    let pairedInvoices = [];
    let items = p.type === 'combined' ? [...p.items] : [];

    if (p.type === 'label') {
      if (p.orderId && invoicesByOrderId.has(p.orderId)) {
        const candidates = invoicesByOrderId
          .get(p.orderId)
          .filter((inv) => !claimedInvoiceIndices.has(inv.pageIndex));
        if (candidates.length > 0) {
          pairedInvoices = candidates;
        }
      }

      if (pairedInvoices.length === 0) {
        for (let j = i + 1; j < pages.length; j++) {
          if (pages[j].type === 'label' || pages[j].type === 'combined') break;
          if (pages[j].type === 'invoice' && !claimedInvoiceIndices.has(pages[j].pageIndex)) {
            pairedInvoices.push(pages[j]);
          }
        }
      }

      for (const inv of pairedInvoices) {
        claimedInvoiceIndices.add(inv.pageIndex);
        items.push(...inv.items);
      }
    }

    const orderId =
      p.orderId ||
      pairedInvoices.find((inv) => inv.orderId)?.orderId ||
      `ORDER-${orders.length + 1}`;

    orders.push({
      id: `order-${orders.length + 1}`,
      labelIndex: orders.length,
      sourcePageIndex: p.pageIndex,
      sourcePageNumber: p.pageNumber,
      pageType: p.type,
      orderId,
      pageWidth: p.pageWidth,
      pageHeight: p.pageHeight,
      invoiceTopY: p.invoiceTopY,
      contentBox: p.contentBox,
      invoicePageNumbers: pairedInvoices.map((inv) => inv.pageNumber),
      items: items.map((it, idx) => ({
        id: `${orders.length + 1}-${idx + 1}`,
        sku: it.sku || '',
        asin: it.asin || '',
        title: it.title || '',
        qty: Math.max(1, parseInt(it.qty, 10) || 1),
      })),
    });
  }

  const billingPagesRemoved = pages.filter((p) => p.type === 'invoice').length;
  const combinedPages = pages.filter((p) => p.type === 'combined').length;
  const totalUnits = orders.reduce(
    (sum, o) => sum + o.items.reduce((s, it) => s + it.qty, 0),
    0
  );

  return {
    orders,
    stats: {
      totalInputPages: pages.length,
      labelCount: orders.length,
      billingPagesRemoved,
      combinedPages,
      totalUnits,
    },
  };
}
