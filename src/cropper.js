/**
 * 4x6 Thermal Label PDF Generator
 * Crops Amazon shipping labels cleanly into 4x6 inch (288 x 432 pt) vector pages,
 * removes all billing/invoice pages, and stamps SKU, Quantity, and Listing Title.
 */

export const PAGE_4X6 = {
  width: 288, // 4 inches * 72 pt
  height: 432, // 6 inches * 72 pt
};

/**
 * Transliterate/strip characters outside WinAnsi encoding so pdf-lib StandardFonts
 * never throw on Rupee symbols, smart quotes, or special Unicode glyphs.
 */
export function sanitizeWinAnsi(text) {
  if (!text) return '';
  return String(text)
    .replace(/₹/g, 'Rs.')
    .replace(/[“”„]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/•/g, '*')
    .replace(/…/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Wrap text to fit within maxWidth using a pdf-lib font.
 */
function wrapText(text, font, fontSize, maxWidth, maxLines = 2) {
  const clean = sanitizeWinAnsi(text);
  if (!clean) return [];

  const words = clean.split(' ');
  const lines = [];
  let currentLine = '';

  const measure = (str) => font.widthOfTextAtSize(str, fontSize);

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = currentLine ? `${currentLine} ${word}` : word;

    if (measure(candidate) <= maxWidth) {
      currentLine = candidate;
      continue;
    }

    if (currentLine) {
      lines.push(currentLine);
      if (lines.length >= maxLines) {
        // Add ellipsis to last line
        lines[maxLines - 1] = truncateToWidth(
          `${lines[maxLines - 1]} ...`,
          font,
          fontSize,
          maxWidth
        );
        return lines;
      }
      currentLine = word;
    } else {
      // Single long word exceeds maxWidth
      currentLine = truncateToWidth(word, font, fontSize, maxWidth);
    }
  }

  if (currentLine) {
    if (lines.length < maxLines) {
      lines.push(currentLine);
    }
  }

  return lines;
}

function truncateToWidth(text, font, fontSize, maxWidth) {
  let str = text;
  while (str.length > 3 && font.widthOfTextAtSize(str, fontSize) > maxWidth) {
    str = `${str.slice(0, -4)}...`;
  }
  return str;
}

/**
 * Compute the PDF bounding box { left, bottom, right, top } to crop from the source page.
 */
export function computeCropBox(order, options = {}) {
  const {
    cropMode = 'auto', // 'auto' | 'top-half' | 'full'
    paddingPt = 6,
    trimTopPct = 0,
    trimBottomPct = 0,
  } = options;

  const { pageWidth, pageHeight, contentBox, pageType, invoiceTopY } = order;

  let left = 0;
  let bottom = 0;
  let right = pageWidth;
  let top = pageHeight;

  if (cropMode === 'auto' && contentBox) {
    left = Math.max(0, contentBox.x - paddingPt);
    bottom = Math.max(
      pageType === 'combined' && invoiceTopY ? invoiceTopY : 0,
      contentBox.y - paddingPt
    );
    right = Math.min(pageWidth, contentBox.x + contentBox.width + paddingPt);
    top = Math.min(pageHeight, contentBox.y + contentBox.height + paddingPt);
  } else if (cropMode === 'top-half') {
    bottom =
      pageType === 'combined' && invoiceTopY
        ? invoiceTopY
        : pageHeight * 0.48;
  } else if (cropMode === 'full' && pageType === 'combined' && invoiceTopY) {
    bottom = invoiceTopY;
  }

  // Apply manual top/bottom trim percentages if specified
  const boxH = Math.max(20, top - bottom);
  const trimTop = (Math.max(0, Math.min(40, trimTopPct)) / 100) * boxH;
  const trimBottom = (Math.max(0, Math.min(40, trimBottomPct)) / 100) * boxH;
  top = Math.max(bottom + 20, top - trimTop);
  bottom = Math.min(top - 20, bottom + trimBottom);

  return {
    left,
    bottom,
    right: Math.max(left + 20, right),
    top: Math.max(bottom + 20, top),
  };
}

/**
 * Prepare footer layout measurements and wrapped lines for one order.
 */
function buildFooterLayout(order, options, fonts) {
  const {
    showSku = true,
    showQty = true,
    showTitle = true,
    maxTitleLines = 2,
  } = options;

  const items = order.items || [];
  if (items.length === 0 || (!showSku && !showQty && !showTitle)) {
    return { height: 0, blocks: [], totalQty: 0 };
  }

  const sideMargin = 10;
  const contentWidth = PAGE_4X6.width - sideMargin * 2;
  const compact = items.length >= 3;
  const skuFontSize = compact ? 8.5 : 9.5;
  const titleFontSize = compact ? 7.5 : 8.2;
  const qtyFontSize = compact ? 8.5 : 9.5;
  const titleLineHeight = titleFontSize + 2.2;
  const headerLineHeight = skuFontSize + 4;
  const itemGap = compact ? 4 : 6;
  const topPad = 7;
  const bottomPad = 6;

  // Cap title lines on dense multi-item orders so the barcode remains large
  const effectiveMaxTitleLines = items.length >= 4 ? 1 : maxTitleLines;

  const blocks = [];
  let totalHeight = topPad + bottomPad;
  let totalQty = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const qty = Math.max(1, parseInt(item.qty, 10) || 1);
    totalQty += qty;

    const skuLabel = showSku
      ? sanitizeWinAnsi(item.sku || item.asin || 'NO-SKU')
      : '';
    const prefix = items.length > 1 ? `${i + 1}. ` : '';
    const skuText = showSku ? `${prefix}SKU: ${skuLabel}` : '';
    const qtyText = showQty ? `QTY: ${qty}` : '';

    const qtyBoxWidth = showQty
      ? Math.max(38, fonts.bold.widthOfTextAtSize(qtyText, qtyFontSize) + 10)
      : 0;

    let titleLines = [];
    if (showTitle && item.title) {
      titleLines = wrapText(
        item.title,
        fonts.regular,
        titleFontSize,
        contentWidth,
        effectiveMaxTitleLines
      );
    }

    const blockHeaderH = showSku || showQty ? headerLineHeight : 0;
    const blockTitleH = titleLines.length * titleLineHeight;
    const blockHeight = blockHeaderH + blockTitleH;

    blocks.push({
      qty,
      qtyText,
      qtyBoxWidth,
      skuText,
      titleLines,
      blockHeaderH,
      blockHeight,
      skuFontSize,
      titleFontSize,
      qtyFontSize,
      titleLineHeight,
    });

    totalHeight += blockHeight;
    if (i < items.length - 1) totalHeight += itemGap;
  }

  // Add subtle summary line if multiple line items
  const hasSummaryBar = items.length > 1 && showQty;
  if (hasSummaryBar) {
    totalHeight += 13;
  }

  return {
    height: Math.min(totalHeight, PAGE_4X6.height * 0.36),
    blocks,
    totalQty,
    hasSummaryBar,
    sideMargin,
    contentWidth,
    topPad,
    bottomPad,
    itemGap,
  };
}

/**
 * Sort orders according to user preference.
 */
export function sortOrders(orders, sortMode = 'original') {
  const copy = [...orders];
  if (sortMode === 'sku') {
    copy.sort((a, b) => {
      const skuA = (a.items[0]?.sku || 'ZZZ').toLowerCase();
      const skuB = (b.items[0]?.sku || 'ZZZ').toLowerCase();
      return skuA.localeCompare(skuB) || a.labelIndex - b.labelIndex;
    });
  } else if (sortMode === 'qty-desc') {
    const sumQty = (o) => o.items.reduce((s, it) => s + (it.qty || 1), 0);
    copy.sort((a, b) => sumQty(b) - sumQty(a) || a.labelIndex - b.labelIndex);
  } else if (sortMode === 'multi-first') {
    const isMulti = (o) =>
      o.items.length > 1 || o.items.some((it) => (it.qty || 1) > 1) ? 1 : 0;
    copy.sort((a, b) => isMulti(b) - isMulti(a) || a.labelIndex - b.labelIndex);
  }
  return copy;
}

/**
 * Generate a 4x6 thermal PDF containing only shipping labels stamped with
 * SKU, Quantity, and Listing Title (all billing/invoice pages removed).
 */
export async function buildCropped4x6Pdf(pdfBytes, orders, options = {}, deps) {
  const { PDFDocument, StandardFonts, rgb } = deps;
  const {
    sortMode = 'original',
    highlightMultiQty = true,
    outerMarginPt = 6,
  } = options;

  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();

  const regularFont = await outDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await outDoc.embedFont(StandardFonts.HelveticaBold);
  const fonts = { regular: regularFont, bold: boldFont };

  const black = rgb(0, 0, 0);
  const darkGray = rgb(0.18, 0.18, 0.18);
  const midGray = rgb(0.55, 0.55, 0.55);
  const white = rgb(1, 1, 1);
  const lightBg = rgb(0.96, 0.96, 0.96);

  const ordered = sortOrders(orders, sortMode);

  for (const order of ordered) {
    const outPage = outDoc.addPage([PAGE_4X6.width, PAGE_4X6.height]);
    const srcPage = srcDoc.getPage(order.sourcePageIndex);

    const cropBox = computeCropBox(order, options);
    const cropW = Math.max(10, cropBox.right - cropBox.left);
    const cropH = Math.max(10, cropBox.top - cropBox.bottom);

    const footer = buildFooterLayout(order, options, fonts);

    // Upper zone for shipping label
    const labelZoneLeft = outerMarginPt;
    const labelZoneRight = PAGE_4X6.width - outerMarginPt;
    const labelZoneBottom = footer.height > 0 ? footer.height + 4 : outerMarginPt;
    const labelZoneTop = PAGE_4X6.height - outerMarginPt;

    const availW = Math.max(40, labelZoneRight - labelZoneLeft);
    const availH = Math.max(40, labelZoneTop - labelZoneBottom);

    const embedded = await outDoc.embedPage(srcPage, cropBox);
    const scale = Math.min(availW / cropW, availH / cropH);
    const drawnW = cropW * scale;
    const drawnH = cropH * scale;

    const drawX = labelZoneLeft + (availW - drawnW) / 2;
    const drawY = labelZoneBottom + (availH - drawnH) / 2;

    outPage.drawPage(embedded, {
      x: drawX,
      y: drawY,
      width: drawnW,
      height: drawnH,
    });

    if (footer.height <= 0) continue;

    // Subtle footer background & crisp divider line for thermal clarity
    outPage.drawRectangle({
      x: 0,
      y: 0,
      width: PAGE_4X6.width,
      height: footer.height,
      color: white,
    });

    outPage.drawLine({
      start: { x: 8, y: footer.height },
      end: { x: PAGE_4X6.width - 8, y: footer.height },
      thickness: 1.1,
      color: black,
      dashArray: [4, 2],
    });

    let cursorY = footer.height - footer.topPad;

    if (footer.hasSummaryBar) {
      const summaryText = `MULTI-ITEM ORDER (${footer.blocks.length} SKUs, ${footer.totalQty} UNITS)`;
      outPage.drawRectangle({
        x: footer.sideMargin,
        y: cursorY - 10,
        width: footer.contentWidth,
        height: 11,
        color: lightBg,
        borderColor: midGray,
        borderWidth: 0.5,
      });
      outPage.drawText(summaryText, {
        x: footer.sideMargin + 4,
        y: cursorY - 7.5,
        size: 6.8,
        font: boldFont,
        color: black,
      });
      cursorY -= 14;
    }

    for (let i = 0; i < footer.blocks.length; i++) {
      const block = footer.blocks[i];
      if (cursorY < footer.bottomPad + 6) break;

      // Draw QTY badge on right side
      if (block.qtyText) {
        const isMulti = block.qty > 1 && highlightMultiQty;
        const badgeH = block.qtyFontSize + 4;
        const badgeX = PAGE_4X6.width - footer.sideMargin - block.qtyBoxWidth;
        const badgeY = cursorY - badgeH + 2;

        outPage.drawRectangle({
          x: badgeX,
          y: badgeY,
          width: block.qtyBoxWidth,
          height: badgeH,
          color: isMulti ? black : white,
          borderColor: black,
          borderWidth: isMulti ? 0 : 0.9,
        });

        const textW = boldFont.widthOfTextAtSize(block.qtyText, block.qtyFontSize);
        outPage.drawText(block.qtyText, {
          x: badgeX + (block.qtyBoxWidth - textW) / 2,
          y: badgeY + 3,
          size: block.qtyFontSize,
          font: boldFont,
          color: isMulti ? white : black,
        });
      }

      // Draw SKU on left side (truncated if needed to avoid colliding with QTY badge)
      if (block.skuText) {
        const maxSkuW =
          footer.contentWidth - (block.qtyBoxWidth > 0 ? block.qtyBoxWidth + 6 : 0);
        const fittedSku = truncateToWidth(block.skuText, boldFont, block.skuFontSize, maxSkuW);
        outPage.drawText(fittedSku, {
          x: footer.sideMargin,
          y: cursorY - block.skuFontSize + 1,
          size: block.skuFontSize,
          font: boldFont,
          color: black,
        });
      }

      cursorY -= block.blockHeaderH;

      // Draw Title lines
      for (const line of block.titleLines) {
        if (cursorY < footer.bottomPad) break;
        outPage.drawText(line, {
          x: footer.sideMargin,
          y: cursorY - block.titleFontSize + 2,
          size: block.titleFontSize,
          font: regularFont,
          color: darkGray,
        });
        cursorY -= block.titleLineHeight;
      }

      if (i < footer.blocks.length - 1) {
        cursorY -= footer.itemGap;
      }
    }
  }

  return await outDoc.save();
}
