/**
 * Amazon India Shipping Label & Tax Invoice Parser
 * Classifies pages, detects shipping label content bounds, and extracts
 * SKU, ASIN, Quantity, and Listing Title from paired Tax Invoice pages.
 */

const ORDER_ID_REGEX = /\b(\d{3}-\d{7}-\d{7})\b/;
const ASIN_REGEX = /\b(B0[A-Z0-9]{8}|[A-Z0-9]{10})\b/;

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

/**
 * Multiply two 2D affine matrices [a, b, c, d, e, f].
 */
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
      // Running average Y keeps multi-item rows aligned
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
 * Compute tight bounding box of non-background graphics and text on a page,
 * optionally restricted above minAllowedY (used for combined label+invoice pages).
 */
async function detectLabelContentBox(pdfJsPage, pageWidth, pageHeight, rows, opsMap, minAllowedY = 0) {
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

    const paintImageOps = new Set([
      opsMap.paintImageXObject,
      opsMap.paintInlineImageXObject,
      opsMap.paintImageMaskXObject,
      opsMap.paintImageXObjectRepeat,
      opsMap.paintImageMaskXObjectRepeat,
    ].filter((v) => v !== undefined));

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === opsMap.save) {
        stack.push(ctm.slice());
      } else if (fn === opsMap.restore) {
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

        const isFullPageBg = w >= pageWidth * 0.96 && h >= pageHeight * 0.96;
        if (!isFullPageBg && w > 2 && h > 2 && y1 > minAllowedY) {
          box = expandBox(box, x0, Math.max(minAllowedY, y0), x1, y1);
        }
      }
    }
  } catch {
    // Fallback gracefully to text-only box if operator list fails
  }

  if (!box) {
    return {
      x: 0,
      y: minAllowedY,
      width: pageWidth,
      height: Math.max(10, pageHeight - minAllowedY),
    };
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
 * Supports patterns like:
 *   "Product Name | B09XYZ1234 ( MY-SKU-01 ) HSN:8518"
 *   "Product Name | B09XYZ1234 (MY-SKU-01)"
 *   "Product Name ( MY-SKU-01 )"
 *   "Product Name SKU: MY-SKU-01"
 */
export function parseDescriptionDetails(rawDesc) {
  let desc = (rawDesc || '').replace(/\s+/g, ' ').trim();
  // Strip HSN code suffixes
  desc = desc.replace(/\bHSN\s*[:\-]?\s*\d{4,8}\b/gi, ' ').replace(/\s+/g, ' ').trim();

  let title = desc;
  let asin = '';
  let sku = '';

  // Primary Amazon India pattern: "<title> | <ASIN> ( <SKU> )"
  const pipeMatch = desc.match(
    /^(.*?)\s*\|\s*([A-Z0-9]{10})\s*\(\s*([^)]+?)\s*\)\s*(.*)$/i
  );
  if (pipeMatch) {
    title = `${pipeMatch[1]} ${pipeMatch[4] || ''}`.trim();
    asin = pipeMatch[2].trim().toUpperCase();
    sku = pipeMatch[3].trim();
  } else {
    // Variant without ASIN before parens, or with "| (SKU)"
    const pipeParenMatch = desc.match(/^(.*?)\s*\|\s*\(\s*([^)]+?)\s*\)\s*(.*)$/);
    if (pipeParenMatch) {
      title = `${pipeParenMatch[1]} ${pipeParenMatch[3] || ''}`.trim();
      sku = pipeParenMatch[2].trim();
    } else {
      // Explicit "SKU: XXX"
      const explicitSku = desc.match(/\bSKU\s*[:\-]\s*([A-Za-z0-9._\-\/]+)\b/i);
      if (explicitSku) {
        sku = explicitSku[1].trim();
        title = desc.replace(explicitSku[0], '').trim();
      }
      // Trailing "<ASIN> (<SKU>)" without pipe
      const trailingAsinSku = title.match(
        /^(.*?)\s+\b(B0[A-Z0-9]{8})\s*\(\s*([^)]+?)\s*\)\s*$/i
      );
      if (trailingAsinSku) {
        title = trailingAsinSku[1].trim();
        asin = trailingAsinSku[2].trim().toUpperCase();
        if (!sku) sku = trailingAsinSku[3].trim();
      } else {
        // Trailing "(SKU)" only if it looks like a code (no spaces or has digits/hyphens/uppercase)
        const trailingSku = title.match(/^(.*?)\s*\(\s*([A-Za-z0-9._\-\/]{2,40})\s*\)\s*$/);
        if (trailingSku && !sku && /[0-9\-_]/.test(trailingSku[2])) {
          title = trailingSku[1].trim();
          sku = trailingSku[2].trim();
        }
      }
    }
  }

  if (!asin) {
    const asinFound = desc.match(ASIN_REGEX);
    if (asinFound && /^B0/i.test(asinFound[1])) {
      asin = asinFound[1].toUpperCase();
    }
  }

  // Clean stray trailing separators
  title = title.replace(/[\|\-–—:,;\s]+$/, '').replace(/\s+/g, ' ').trim();

  return { title, asin, sku };
}

function isNonProductDescription(text) {
  const cleaned = (text || '').trim();
  if (!cleaned) return true;
  return NON_PRODUCT_TITLES.some((re) => re.test(cleaned));
}

/**
 * Parse line items from visual rows of an Amazon India Tax Invoice section.
 */
export function parseInvoiceLineItems(rows) {
  // Locate the table header row (contains Description and typically Qty / Unit Price / Sl)
  let headerIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    const lower = rows[i].text.toLowerCase();
    if (
      lower.includes('description') &&
      (lower.includes('qty') || lower.includes('unit price') || lower.includes('total'))
    ) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    return parseInvoiceLineItemsFallback(rows);
  }

  const headerRow = rows[headerIdx];
  const headerItems = headerRow.items;

  const findHeaderItem = (pattern) =>
    headerItems.find((it) => pattern.test(it.str.trim()));

  const slHeader = findHeaderItem(/^sl\.?(\s*no\.?)?$/i);
  const descHeader = findHeaderItem(/description/i);
  const unitHeader = findHeaderItem(/unit\s*price/i);
  const discountHeader = findHeaderItem(/discount/i);
  const qtyHeader = findHeaderItem(/^qty\.?$/i) || findHeaderItem(/quantity/i);
  const netHeader = findHeaderItem(/net\s*amount/i);
  const taxHeader = findHeaderItem(/tax/i);

  const descMinX = descHeader
    ? descHeader.x - 10
    : slHeader
      ? slHeader.x + slHeader.width + 4
      : 45;

  const postDescHeaders = [unitHeader, discountHeader, qtyHeader, netHeader, taxHeader]
    .filter(Boolean)
    .sort((a, b) => a.x - b.x);
  const descMaxX =
    postDescHeaders.length > 0 ? postDescHeaders[0].x - 6 : descMinX + 240;

  const slMaxX = descHeader ? descHeader.x - 6 : descMinX;

  let qtyMinX = null;
  let qtyMaxX = null;
  if (qtyHeader) {
    const idx = headerItems.indexOf(qtyHeader);
    const prev = idx > 0 ? headerItems[idx - 1] : null;
    const next = idx < headerItems.length - 1 ? headerItems[idx + 1] : null;
    qtyMinX = prev ? (prev.x + prev.width + qtyHeader.x) / 2 : qtyHeader.x - 18;
    qtyMaxX = next
      ? (qtyHeader.x + qtyHeader.width + next.x) / 2
      : qtyHeader.x + qtyHeader.width + 20;
  }

  const items = [];
  let currentBlock = null;

  const flushBlock = () => {
    if (!currentBlock) return;
    const rawDesc = currentBlock.descParts.join(' ').replace(/\s+/g, ' ').trim();
    if (rawDesc && !isNonProductDescription(rawDesc)) {
      const parsed = parseDescriptionDetails(rawDesc);
      if (parsed.title || parsed.sku || parsed.asin) {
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

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    const rowLower = row.text.toLowerCase();

    // Stop when reaching summary footer of invoice table
    if (
      /^total\s*:/i.test(row.text) ||
      rowLower.startsWith('amount in words') ||
      rowLower.startsWith('whether tax is payable') ||
      rowLower.startsWith('authorized signatory')
    ) {
      flushBlock();
      break;
    }

    // Ignore secondary header repeats if multi-page
    if (rowLower.includes('description') && rowLower.includes('unit price')) {
      continue;
    }

    const slTokens = row.items
      .filter((it) => it.x + it.width * 0.5 < slMaxX)
      .map((it) => it.str.trim())
      .join('');
    const isNewSerial = /^\d{1,3}\.?$/.test(slTokens);

    const descText = row.items
      .filter((it) => {
        const mid = it.x + it.width * 0.25;
        return mid >= descMinX && it.x <= descMaxX;
      })
      .map((it) => it.str.trim())
      .filter(Boolean)
      .join(' ');

    let rowQty = null;
    if (qtyMinX !== null && qtyMaxX !== null) {
      const qtyCandidate = row.items
        .filter((it) => {
          const mid = it.x + it.width * 0.5;
          return mid >= qtyMinX && mid <= qtyMaxX;
        })
        .map((it) => it.str.trim())
        .join('');
      if (/^\d{1,4}$/.test(qtyCandidate)) {
        rowQty = parseInt(qtyCandidate, 10);
      }
    }

    // Fallback qty extraction if column X missed slightly (look for standalone integer near price)
    if (rowQty === null && (isNewSerial || (!currentBlock && descText))) {
      const postDescTokens = row.items
        .filter((it) => it.x > descMaxX)
        .map((it) => it.str.trim());
      const intTokens = postDescTokens.filter((t) => /^\d{1,3}$/.test(t));
      if (intTokens.length >= 1) {
        rowQty = parseInt(intTokens[0], 10);
      }
    }

    if (isNewSerial) {
      flushBlock();
      currentBlock = {
        descParts: descText ? [descText] : [],
        qty: rowQty ?? 1,
      };
    } else if (currentBlock) {
      if (descText) {
        // If a non-product row like "Shipping Charges" appears without a serial number, finish prior item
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

/**
 * Regex fallback for non-standard invoice tables where columns aren't aligned.
 */
function parseInvoiceLineItemsFallback(rows) {
  const fullText = rows.map((r) => r.text).join('\n');
  const items = [];
  const lines = fullText.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\|\s*[A-Z0-9]{10}\s*\([^)]+\)/i.test(line) || /\bSKU\s*[:\-]/i.test(line)) {
      // Combine with previous line if title wrapped
      const prev = i > 0 && !/description|sl\.?\s*no|invoice/i.test(lines[i - 1]) ? lines[i - 1] : '';
      const combined = `${prev} ${line}`.trim();
      const parsed = parseDescriptionDetails(combined);
      const qtyMatch = combined.match(/\b(\d{1,3})\s+(?:₹|Rs\.?|INR|\d+\.\d{2})/i) ||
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

    // Check where "Tax Invoice" / "Bill of Supply" appears vertically
    const invoiceHeadingRow = rows.find((r) =>
      /tax\s*invoice|bill\s*of\s*supply|cash\s*memo/i.test(r.text)
    );

    const orderMatch = fullText.match(ORDER_ID_REGEX);
    const orderId = orderMatch ? orderMatch[1] : '';

    let type = 'label';
    let invoiceTopY = null;

    if (rows.length === 0) {
      type = 'blank';
    } else if (
      invoiceHeadingRow &&
      invoiceHeadingRow.y < pageHeight * 0.68 &&
      labelHits >= 1 &&
      rows.some((r) => r.y > invoiceHeadingRow.y + 40)
    ) {
      // Combined page: shipping label on top, tax invoice below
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

    let contentBox = null;
    if (type === 'label' || type === 'combined') {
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

  // Build Order ID -> invoice pages lookup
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
      // 1. Try matching by Order ID
      if (p.orderId && invoicesByOrderId.has(p.orderId)) {
        const candidates = invoicesByOrderId
          .get(p.orderId)
          .filter((inv) => !claimedInvoiceIndices.has(inv.pageIndex));
        if (candidates.length > 0) {
          pairedInvoices = candidates;
        }
      }

      // 2. Fallback: pair with immediately following invoice pages until the next label page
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
