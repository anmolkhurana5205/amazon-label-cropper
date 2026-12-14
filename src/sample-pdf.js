/**
 * Generates a realistic multi-order Amazon India Easy Ship label + Tax Invoice PDF
 * for testing and instant one-click demo preview.
 */

function drawFakeBarcode(page, x, y, width, height, rgb) {
  const black = rgb(0, 0, 0);
  let cursor = x;
  const pattern = [2, 1, 3, 1, 1, 2, 1, 3, 2, 1, 1, 2, 3, 1, 2, 1, 2, 2, 1, 3, 1, 1, 2, 1, 2];
  let idx = 0;
  while (cursor < x + width - 3) {
    const barW = pattern[idx % pattern.length];
    const gapW = pattern[(idx + 3) % pattern.length];
    if (cursor + barW <= x + width) {
      page.drawRectangle({ x: cursor, y, width: barW, height, color: black });
    }
    cursor += barW + gapW;
    idx++;
  }
}

function drawShippingLabelBlock(page, topY, order, fonts, rgb) {
  const black = rgb(0, 0, 0);
  const gray = rgb(0.35, 0.35, 0.35);
  const left = 54;
  const width = 280;
  const height = 390;
  const bottomY = topY - height;

  // Outer label border
  page.drawRectangle({
    x: left,
    y: bottomY,
    width,
    height,
    borderColor: black,
    borderWidth: 1.2,
  });

  // Top Header: ATS / Easy Ship
  page.drawText('amazon.in', { x: left + 12, y: topY - 24, size: 13, font: fonts.bold, color: black });
  page.drawRectangle({ x: left + 195, y: topY - 28, width: 74, height: 18, color: black });
  page.drawText(order.serviceType, { x: left + 204, y: topY - 23, size: 9, font: fonts.bold, color: rgb(1, 1, 1) });

  page.drawLine({ start: { x: left, y: topY - 36 }, end: { x: left + width, y: topY - 36 }, thickness: 0.8, color: black });

  // Routing & Payment Row
  page.drawText(order.routeCode, { x: left + 12, y: topY - 62, size: 22, font: fonts.bold, color: black });
  page.drawText(order.paymentType, { x: left + 205, y: topY - 58, size: 12, font: fonts.bold, color: black });

  page.drawLine({ start: { x: left, y: topY - 72 }, end: { x: left + width, y: topY - 72 }, thickness: 0.8, color: black });

  // AWB Barcode
  drawFakeBarcode(page, left + 20, topY - 128, width - 40, 44, rgb);
  page.drawText(`AWB: ${order.awb}`, { x: left + 82, y: topY - 142, size: 9.5, font: fonts.bold, color: black });

  page.drawLine({ start: { x: left, y: topY - 152 }, end: { x: left + width, y: topY - 152 }, thickness: 0.8, color: black });

  // Ship To block
  page.drawText('Ship To:', { x: left + 12, y: topY - 170, size: 9.5, font: fonts.bold, color: black });
  page.drawText(order.customerName, { x: left + 12, y: topY - 185, size: 10, font: fonts.bold, color: black });
  page.drawText(order.addressLine1, { x: left + 12, y: topY - 199, size: 9, font: fonts.regular, color: black });
  page.drawText(order.addressLine2, { x: left + 12, y: topY - 212, size: 9, font: fonts.regular, color: black });
  page.drawText(`PIN: ${order.pin}`, { x: left + 12, y: topY - 226, size: 9.5, font: fonts.bold, color: black });

  page.drawLine({ start: { x: left, y: topY - 240 }, end: { x: left + width, y: topY - 240 }, thickness: 0.8, color: black });

  // Order ID & Seller details
  page.drawText(`Order ID: ${order.orderId}`, { x: left + 12, y: topY - 258, size: 9.5, font: fonts.bold, color: black });
  page.drawText(`Weight: ${order.weight}   |   Dim: 18x12x6 cm`, { x: left + 12, y: topY - 273, size: 8.5, font: fonts.regular, color: gray });
  page.drawText('Sold By: Anmol Retail Pvt Ltd, Bengaluru 560001', { x: left + 12, y: topY - 290, size: 8, font: fonts.regular, color: gray });

  // Secondary barcode at bottom of label
  drawFakeBarcode(page, left + 35, bottomY + 32, width - 70, 36, rgb);
  page.drawText(order.orderId, { x: left + 90, y: bottomY + 18, size: 8.5, font: fonts.regular, color: black });
}

function drawTaxInvoiceBlock(page, topY, order, fonts, rgb) {
  const black = rgb(0, 0, 0);
  const gray = rgb(0.35, 0.35, 0.35);
  const left = 36;
  const tableW = 523;

  page.drawText('Tax Invoice/Bill of Supply/Cash Memo', {
    x: left + 165,
    y: topY,
    size: 11,
    font: fonts.bold,
    color: black,
  });
  page.drawText('(Original for Recipient)', {
    x: left + 215,
    y: topY - 14,
    size: 8.5,
    font: fonts.regular,
    color: gray,
  });

  page.drawText(`Order Number: ${order.orderId}`, { x: left, y: topY - 38, size: 9, font: fonts.bold, color: black });
  page.drawText(`Invoice Number: ${order.invoiceNo}`, { x: left + 320, y: topY - 38, size: 9, font: fonts.bold, color: black });
  page.drawText(`Order Date: 14.12.2026`, { x: left, y: topY - 52, size: 8.5, font: fonts.regular, color: black });
  page.drawText(`Billing Address: ${order.customerName}, ${order.addressLine2}`, {
    x: left,
    y: topY - 68,
    size: 8.5,
    font: fonts.regular,
    color: gray,
  });

  // Table header
  const headerY = topY - 96;
  page.drawRectangle({
    x: left,
    y: headerY - 6,
    width: tableW,
    height: 18,
    color: rgb(0.92, 0.92, 0.92),
    borderColor: black,
    borderWidth: 0.6,
  });

  page.drawText('Sl.', { x: left + 4, y: headerY, size: 8, font: fonts.bold, color: black });
  page.drawText('Description', { x: left + 34, y: headerY, size: 8, font: fonts.bold, color: black });
  page.drawText('Unit Price', { x: left + 295, y: headerY, size: 8, font: fonts.bold, color: black });
  page.drawText('Qty', { x: left + 355, y: headerY, size: 8, font: fonts.bold, color: black });
  page.drawText('Net Amount', { x: left + 390, y: headerY, size: 8, font: fonts.bold, color: black });
  page.drawText('Total Amount', { x: left + 458, y: headerY, size: 8, font: fonts.bold, color: black });

  let y = headerY - 20;
  let grandTotal = 0;

  order.items.forEach((item, idx) => {
    const lineTotal = item.unitPrice * item.qty;
    grandTotal += lineTotal;

    page.drawText(String(idx + 1), { x: left + 6, y, size: 8, font: fonts.regular, color: black });
    page.drawText(item.title, { x: left + 34, y, size: 8, font: fonts.regular, color: black });
    page.drawText(`Rs.${item.unitPrice.toFixed(2)}`, { x: left + 295, y, size: 8, font: fonts.regular, color: black });
    page.drawText(String(item.qty), { x: left + 360, y, size: 8, font: fonts.bold, color: black });
    page.drawText(`Rs.${lineTotal.toFixed(2)}`, { x: left + 390, y, size: 8, font: fonts.regular, color: black });
    page.drawText(`Rs.${lineTotal.toFixed(2)}`, { x: left + 458, y, size: 8, font: fonts.bold, color: black });

    y -= 12;
    page.drawText(`| ${item.asin} ( ${item.sku} )`, { x: left + 34, y, size: 8, font: fonts.bold, color: black });
    y -= 11;
    page.drawText(`HSN:${item.hsn}`, { x: left + 34, y, size: 7.5, font: fonts.regular, color: gray });
    y -= 16;
  });

  // Shipping charges row (parser should ignore this row!)
  page.drawText('Shipping Charges', { x: left + 34, y, size: 8, font: fonts.regular, color: gray });
  page.drawText('Rs.40.00', { x: left + 458, y, size: 8, font: fonts.regular, color: gray });
  y -= 16;

  page.drawLine({ start: { x: left, y: y + 8 }, end: { x: left + tableW, y: y + 8 }, thickness: 0.6, color: black });
  page.drawText('TOTAL:', { x: left + 34, y: y - 4, size: 9, font: fonts.bold, color: black });
  page.drawText(`Rs.${(grandTotal + 40).toFixed(2)}`, { x: left + 458, y: y - 4, size: 9, font: fonts.bold, color: black });
}

export async function createSampleAmazonPdf(deps) {
  const { PDFDocument, StandardFonts, rgb } = deps;
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fonts = { regular, bold };

  const sampleOrders = [
    {
      orderId: '403-8412905-1940312',
      invoiceNo: 'IN-2026-4410',
      serviceType: 'EASY SHIP',
      routeCode: 'DEL4 / BOM',
      paymentType: 'PREPAID',
      awb: '348920194821',
      customerName: 'Rohan Sharma',
      addressLine1: 'Flat 402, Emerald Residency, Indiranagar',
      addressLine2: 'Bengaluru, Karnataka',
      pin: '560038',
      weight: '0.45 kg',
      mode: 'two-page',
      items: [
        {
          title: 'Wireless Bluetooth Neckband Earphones with Mic (Matte Black)',
          asin: 'B09K7M2X1P',
          sku: 'NB-BLK-01',
          hsn: '8518',
          qty: 1,
          unitPrice: 799,
        },
      ],
    },
    {
      orderId: '408-1192045-8823104',
      invoiceNo: 'IN-2026-4411',
      serviceType: 'EASY SHIP',
      routeCode: 'BLR5 / HYD',
      paymentType: 'COD Rs.1640',
      awb: '348920194995',
      customerName: 'Priya Nair',
      addressLine1: '14 MG Road, Near Metro Station',
      addressLine2: 'Kochi, Kerala',
      pin: '682016',
      weight: '0.80 kg',
      mode: 'two-page',
      items: [
        {
          title: '100W Braided USB-C to USB-C Fast Charging Cable (2 Meter)',
          asin: 'B0C4T9L8QW',
          sku: 'USBC-100W-2M',
          hsn: '8544',
          qty: 3,
          unitPrice: 399,
        },
        {
          title: 'MagSafe Clear Shockproof Silicone Case for iPhone 15',
          asin: 'B0D2P8V3MN',
          sku: 'CASE-IP15-CLR',
          hsn: '3926',
          qty: 2,
          unitPrice: 249,
        },
      ],
    },
    {
      orderId: '405-6630182-5109247',
      invoiceNo: 'IN-2026-4412',
      serviceType: 'SELF SHIP',
      routeCode: 'BOM2 / PNQ',
      paymentType: 'PREPAID',
      awb: '774019283741',
      customerName: 'Amit Verma',
      addressLine1: 'B-19 Koregaon Park, Lane 6',
      addressLine2: 'Pune, Maharashtra',
      pin: '411001',
      weight: '0.60 kg',
      mode: 'combined',
      items: [
        {
          title: 'Foldable LED Desk Lamp with 3 Color Modes & Touch Dimmer',
          asin: 'B0B7W4K9RT',
          sku: 'LED-DESK-PRO',
          hsn: '9405',
          qty: 1,
          unitPrice: 1299,
        },
      ],
    },
  ];

  // A4 dimensions: 595 x 842 pt
  for (const order of sampleOrders) {
    if (order.mode === 'two-page') {
      const labelPage = doc.addPage([595, 842]);
      drawShippingLabelBlock(labelPage, 800, order, fonts, rgb);

      const invoicePage = doc.addPage([595, 842]);
      drawTaxInvoiceBlock(invoicePage, 790, order, fonts, rgb);
    } else {
      // Combined single page: label on top half, invoice on bottom half
      const combinedPage = doc.addPage([595, 842]);
      drawShippingLabelBlock(combinedPage, 815, order, fonts, rgb);
      drawTaxInvoiceBlock(combinedPage, 375, order, fonts, rgb);
    }
  }

  return await doc.save();
}
