import { PDFDocument, StandardFonts, rgb } from '../vendor/pdf-lib.esm.min.js';
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { analyzeAmazonPdf, pairLabelsWithInvoices } from './parser.js';
import { buildCropped4x6Pdf, sortOrders } from './cropper.js';
import { createSampleAmazonPdf } from './sample-pdf.js';
import { saveUploadedPdfsToBackend } from './uploader.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
const STANDARD_FONT_DATA_URL = new URL('../vendor/standard_fonts/', import.meta.url).href;

const pdfDeps = { PDFDocument, StandardFonts, rgb };

const state = {
  // Each uploaded file gets an entry so multiple PDFs can be merged cleanly
  files: [], // [{ name, bytes }]
  orders: [], // [{ ...order, fileIndex }]
  stats: {
    totalInputPages: 0,
    labelCount: 0,
    billingPagesRemoved: 0,
    totalUnits: 0,
  },
  outputBytes: null,
  previewDoc: null,
  currentPage: 1,
  baseFileName: 'amazon-labels-4x6',
};

const els = {
  uploadCard: document.getElementById('uploadCard'),
  dropzone: document.getElementById('dropzone'),
  pdfInput: document.getElementById('pdfInput'),
  browseBtn: document.getElementById('browseBtn'),
  sampleBtn: document.getElementById('sampleBtn'),
  statusBanner: document.getElementById('statusBanner'),
  workspace: document.getElementById('workspace'),
  statLabels: document.getElementById('statLabels'),
  statRemoved: document.getElementById('statRemoved'),
  statUnits: document.getElementById('statUnits'),
  statInputPages: document.getElementById('statInputPages'),
  resetBtn: document.getElementById('resetBtn'),
  printBtn: document.getElementById('printBtn'),
  downloadBtn: document.getElementById('downloadBtn'),
  optShowSku: document.getElementById('optShowSku'),
  optShowQty: document.getElementById('optShowQty'),
  optShowTitle: document.getElementById('optShowTitle'),
  optHighlightMulti: document.getElementById('optHighlightMulti'),
  optMaxTitleLines: document.getElementById('optMaxTitleLines'),
  optSortMode: document.getElementById('optSortMode'),
  optCropMode: document.getElementById('optCropMode'),
  optTrimTop: document.getElementById('optTrimTop'),
  optTrimBottom: document.getElementById('optTrimBottom'),
  trimTopVal: document.getElementById('trimTopVal'),
  trimBottomVal: document.getElementById('trimBottomVal'),
  prevPageBtn: document.getElementById('prevPageBtn'),
  nextPageBtn: document.getElementById('nextPageBtn'),
  pagerText: document.getElementById('pagerText'),
  previewMeta: document.getElementById('previewMeta'),
  previewCanvas: document.getElementById('previewCanvas'),
  ordersTbody: document.getElementById('ordersTbody'),
};

function showStatus(message, type = 'info') {
  els.statusBanner.textContent = message;
  els.statusBanner.className = `status-banner ${type}`;
}

function clearStatus() {
  els.statusBanner.className = 'status-banner hidden';
  els.statusBanner.textContent = '';
}

function getOptions() {
  return {
    showSku: els.optShowSku.checked,
    showQty: els.optShowQty.checked,
    showTitle: els.optShowTitle.checked,
    highlightMultiQty: els.optHighlightMulti.checked,
    maxTitleLines: parseInt(els.optMaxTitleLines.value, 10) || 2,
    sortMode: els.optSortMode.value,
    cropMode: els.optCropMode.value,
    trimTopPct: parseInt(els.optTrimTop.value, 10) || 0,
    trimBottomPct: parseInt(els.optTrimBottom.value, 10) || 0,
  };
}

/**
 * Merge multiple uploaded PDFs into a single PDF byte array so cropper.js
 * can embed pages seamlessly using a unified sourcePageIndex.
 */
async function mergeInputPdfs(fileList) {
  if (fileList.length === 1) {
    return fileList[0].bytes;
  }
  const merged = await PDFDocument.create();
  for (const file of fileList) {
    const src = await PDFDocument.load(file.bytes, { ignoreEncryption: true });
    const copied = await merged.copyPages(src, src.getPageIndices());
    for (const p of copied) merged.addPage(p);
  }
  return await merged.save();
}

async function handlePdfBuffers(fileEntries) {
  try {
    showStatus('Analyzing Amazon shipping labels and Tax Invoice pages...', 'info');
    const mergedBytes = await mergeInputPdfs(fileEntries);
    const pages = await analyzeAmazonPdf(mergedBytes, pdfjsLib, {
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
    });
    const parsed = pairLabelsWithInvoices(pages);

    if (parsed.orders.length === 0) {
      showStatus(
        'No shipping label pages were detected in this PDF. Please upload an Amazon Seller Central label PDF.',
        'error'
      );
      return;
    }

    state.mergedBytes = mergedBytes;
    state.orders = parsed.orders;
    state.stats = parsed.stats;
    state.currentPage = 1;

    const firstBase = fileEntries[0].name.replace(/\.pdf$/i, '');
    state.baseFileName =
      fileEntries.length > 1
        ? `${firstBase}-and-${fileEntries.length - 1}-more-4x6`
        : `${firstBase}-4x6`;

    els.uploadCard.classList.add('hidden');
    els.workspace.classList.remove('hidden');
    clearStatus();

    updateStatsUI();
    renderOrdersTable();
    await regenerateOutput();
  } catch (err) {
    console.error(err);
    showStatus(`Could not process PDF: ${err.message || err}`, 'error');
  }
}

function updateStatsUI() {
  const totalUnits = state.orders.reduce(
    (sum, o) => sum + o.items.reduce((s, it) => s + (parseInt(it.qty, 10) || 1), 0),
    0
  );
  els.statLabels.textContent = String(state.orders.length);
  els.statRemoved.textContent = String(state.stats.billingPagesRemoved);
  els.statUnits.textContent = String(totalUnits);
  els.statInputPages.textContent = String(state.stats.totalInputPages);
}

async function regenerateOutput() {
  if (!state.mergedBytes || state.orders.length === 0) return;

  const options = getOptions();
  state.outputBytes = await buildCropped4x6Pdf(
    state.mergedBytes,
    state.orders,
    options,
    pdfDeps
  );

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(state.outputBytes),
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    isEvalSupported: false,
  });
  state.previewDoc = await loadingTask.promise;

  if (state.currentPage > state.previewDoc.numPages) {
    state.currentPage = state.previewDoc.numPages;
  }
  await renderPreviewPage(state.currentPage);
  highlightActiveOrderRow();
}

async function renderPreviewPage(pageNum) {
  if (!state.previewDoc) return;
  const total = state.previewDoc.numPages;
  const clamped = Math.max(1, Math.min(total, pageNum));
  state.currentPage = clamped;

  const page = await state.previewDoc.getPage(clamped);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const displayScale = 1.35;
  const viewport = page.getViewport({ scale: displayScale * dpr });

  const canvas = els.previewCanvas;
  const ctx = canvas.getContext('2d');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
  canvas.style.height = `${Math.round(viewport.height / dpr)}px`;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  els.pagerText.textContent = `${clamped} / ${total}`;
  els.prevPageBtn.disabled = clamped <= 1;
  els.nextPageBtn.disabled = clamped >= total;

  const sorted = sortOrders(state.orders, els.optSortMode.value);
  const activeOrder = sorted[clamped - 1];
  if (activeOrder) {
    els.previewMeta.textContent = `4 × 6 in (288 × 432 pt) · Order ${activeOrder.orderId}`;
  }
}

function renderOrdersTable() {
  const tbody = els.ordersTbody;
  tbody.innerHTML = '';

  const sorted = sortOrders(state.orders, els.optSortMode.value);

  sorted.forEach((order, displayIdx) => {
    // Ensure at least one editable item row per label
    if (order.items.length === 0) {
      order.items.push({
        id: `${order.labelIndex + 1}-1`,
        sku: '',
        asin: '',
        title: '',
        qty: 1,
      });
    }

    const tr = document.createElement('tr');
    tr.dataset.displayPage = String(displayIdx + 1);

    // #
    const tdNum = document.createElement('td');
    tdNum.textContent = String(displayIdx + 1);
    tr.appendChild(tdNum);

    // Order ID button -> jumps preview to this label
    const tdOrder = document.createElement('td');
    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'order-link-btn';
    jumpBtn.textContent = order.orderId;
    jumpBtn.title = 'Jump preview to this label';
    jumpBtn.addEventListener('click', () => {
      renderPreviewPage(displayIdx + 1);
      highlightActiveOrderRow();
    });
    tdOrder.appendChild(jumpBtn);
    tr.appendChild(tdOrder);

    // SKU stack
    const tdSku = document.createElement('td');
    const skuStack = document.createElement('div');
    skuStack.className = 'item-stack';

    // Qty stack
    const tdQty = document.createElement('td');
    const qtyStack = document.createElement('div');
    qtyStack.className = 'item-stack';

    // Title stack
    const tdTitle = document.createElement('td');
    const titleStack = document.createElement('div');
    titleStack.className = 'item-stack';

    let debounceTimer = null;
    const scheduleRefresh = () => {
      updateStatsUI();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        regenerateOutput();
      }, 180);
    };

    order.items.forEach((item) => {
      const skuIn = document.createElement('input');
      skuIn.type = 'text';
      skuIn.className = 'cell-input';
      skuIn.value = item.sku;
      skuIn.placeholder = 'Enter SKU';
      skuIn.addEventListener('input', (e) => {
        item.sku = e.target.value;
        scheduleRefresh();
      });
      skuStack.appendChild(skuIn);

      const qtyIn = document.createElement('input');
      qtyIn.type = 'number';
      qtyIn.min = '1';
      qtyIn.max = '999';
      qtyIn.className = 'cell-input qty-input';
      qtyIn.value = String(item.qty);
      qtyIn.addEventListener('input', (e) => {
        item.qty = Math.max(1, parseInt(e.target.value, 10) || 1);
        scheduleRefresh();
      });
      qtyStack.appendChild(qtyIn);

      const titleIn = document.createElement('input');
      titleIn.type = 'text';
      titleIn.className = 'cell-input title-input';
      titleIn.value = item.title;
      titleIn.placeholder = 'Enter listing title';
      titleIn.addEventListener('input', (e) => {
        item.title = e.target.value;
        scheduleRefresh();
      });
      titleStack.appendChild(titleIn);
    });

    tdSku.appendChild(skuStack);
    tdQty.appendChild(qtyStack);
    tdTitle.appendChild(titleStack);
    tr.appendChild(tdSku);
    tr.appendChild(tdQty);
    tr.appendChild(tdTitle);

    // Billing status
    const tdStatus = document.createElement('td');
    const badge = document.createElement('span');
    if (order.pageType === 'combined') {
      badge.className = 'badge badge-green';
      badge.textContent = 'Invoice cropped out';
    } else if (order.invoicePageNumbers.length > 0) {
      badge.className = 'badge badge-green';
      badge.textContent = `Page ${order.invoicePageNumbers.join(', ')} dropped`;
    } else {
      badge.className = 'badge badge-muted';
      badge.textContent = 'No invoice page';
    }
    tdStatus.appendChild(badge);
    tr.appendChild(tdStatus);

    tbody.appendChild(tr);
  });

  highlightActiveOrderRow();
}

function highlightActiveOrderRow() {
  const rows = els.ordersTbody.querySelectorAll('tr');
  rows.forEach((r) => {
    const isMatch = Number(r.dataset.displayPage) === state.currentPage;
    r.classList.toggle('active-row', isMatch);
  });
}

async function handleSelectedFiles(files) {
  const pdfFiles = Array.from(files || []).filter(
    (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
  );
  if (pdfFiles.length === 0) {
    showStatus('Please select valid PDF files downloaded from Amazon Seller Central.', 'error');
    return;
  }

  const entries = [];
  for (const f of pdfFiles) {
    const buf = await f.arrayBuffer();
    entries.push({ name: f.name, bytes: new Uint8Array(buf) });
  }
  // Copy bytes before pdf.js worker can transfer/detach buffers
  const backupEntries = entries.map((e) => ({ name: e.name, bytes: e.bytes.slice() }));
  void saveUploadedPdfsToBackend(backupEntries);
  await handlePdfBuffers(entries);
}

// Event Listeners
els.browseBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.pdfInput.click();
});

els.dropzone.addEventListener('click', (e) => {
  if (e.target.closest('button')) return;
  els.pdfInput.click();
});

els.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    els.pdfInput.click();
  }
});

els.pdfInput.addEventListener('change', (e) => {
  if (e.target.files?.length) {
    handleSelectedFiles(e.target.files);
  }
});

els.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropzone.classList.add('drag-over');
});

els.dropzone.addEventListener('dragleave', () => {
  els.dropzone.classList.remove('drag-over');
});

els.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('drag-over');
  if (e.dataTransfer?.files?.length) {
    handleSelectedFiles(e.dataTransfer.files);
  }
});

els.sampleBtn.addEventListener('click', async (e) => {
  e.stopPropagation();
  showStatus('Generating sample Amazon India Easy Ship PDF...', 'info');
  const sampleBytes = await createSampleAmazonPdf(pdfDeps);
  await handlePdfBuffers([{ name: 'amazon-easyship-sample.pdf', bytes: sampleBytes }]);
});

els.resetBtn.addEventListener('click', () => {
  state.mergedBytes = null;
  state.orders = [];
  state.outputBytes = null;
  state.previewDoc = null;
  els.pdfInput.value = '';
  els.workspace.classList.add('hidden');
  els.uploadCard.classList.remove('hidden');
  clearStatus();
});

els.downloadBtn.addEventListener('click', () => {
  if (!state.outputBytes) return;
  const blob = new Blob([state.outputBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.baseFileName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

els.printBtn.addEventListener('click', () => {
  if (!state.outputBytes) return;
  const blob = new Blob([state.outputBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank');
  if (win) {
    win.addEventListener('load', () => {
      win.focus();
      win.print();
    });
  }
});

els.prevPageBtn.addEventListener('click', async () => {
  await renderPreviewPage(state.currentPage - 1);
  highlightActiveOrderRow();
});

els.nextPageBtn.addEventListener('click', async () => {
  await renderPreviewPage(state.currentPage + 1);
  highlightActiveOrderRow();
});

// Live settings listeners
const settingInputs = [
  els.optShowSku,
  els.optShowQty,
  els.optShowTitle,
  els.optHighlightMulti,
  els.optMaxTitleLines,
  els.optCropMode,
];

settingInputs.forEach((el) => {
  el.addEventListener('change', () => regenerateOutput());
});

els.optSortMode.addEventListener('change', () => {
  state.currentPage = 1;
  renderOrdersTable();
  regenerateOutput();
});

els.optTrimTop.addEventListener('input', () => {
  els.trimTopVal.textContent = `${els.optTrimTop.value}%`;
  regenerateOutput();
});

els.optTrimBottom.addEventListener('input', () => {
  els.trimBottomVal.textContent = `${els.optTrimBottom.value}%`;
  regenerateOutput();
});
