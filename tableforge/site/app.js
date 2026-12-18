import { normalizeTableMatrix, extractHeaderAndRows } from './core/table-normalizer.js';
import { applyTransforms } from './core/cleaner.js';
import { toCsv, toTsv, toMarkdown } from './core/exporters.js';
import { buildXlsx } from './core/xlsx-writer.js';
import { CONFIG } from './core/config.js';

const SAMPLES = {
  ecommerce: `<table class="pricing-grid">
  <thead>
    <tr>
      <th>  Product SKU  </th>
      <th>  Product Name  </th>
      <th>  Category  </th>
      <th>  Unit Price  </th>
      <th>  Stock Status  </th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>  TF-101  </td>
      <td>  Mechanical Keycap Set  </td>
      <td rowspan="2">  Accessories  </td>
      <td>  $79.00  </td>
      <td>  In Stock  </td>
    </tr>
    <tr>
      <td>  TF-102  </td>
      <td>  USB-C Braided Dock  </td>
      <td>  USD 149.50  </td>
      <td>  Low Stock  </td>
    </tr>
    <tr>
      <td>  TF-103  </td>
      <td>  Ergonomic Split Keyboard  </td>
      <td>  Hardware  </td>
      <td>  $1,299.00  </td>
      <td>  In Stock  </td>
    </tr>
    <tr>
      <td>  TF-103  </td>
      <td>  Ergonomic Split Keyboard  </td>
      <td>  Hardware  </td>
      <td>  $1,299.00  </td>
      <td>  In Stock  </td>
    </tr>
    <tr>
      <td>  TF-104  </td>
      <td>  4K OLED Desk Monitor  </td>
      <td>  Displays  </td>
      <td>  €899.00  </td>
      <td>  Preorder  </td>
    </tr>
  </tbody>
</table>`,

  saas: `<table>
  <thead>
    <tr>
      <th>  Company  </th>
      <th>  Contact  </th>
      <th>  Plan Tier  </th>
      <th>  Est. ARR  </th>
      <th>  Region  </th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>  Northstar Analytics  </td>
      <td>  maya@northstar.example  </td>
      <td>  Growth  </td>
      <td>  $14,400  </td>
      <td>  US-West  </td>
    </tr>
    <tr>
      <td>  Kestrel Logistics  </td>
      <td>  rohan@kestrel.example  </td>
      <td>  Scale  </td>
      <td>  $28,500  </td>
      <td>  APAC  </td>
    </tr>
    <tr>
      <td>  Kestrel Logistics  </td>
      <td>  rohan@kestrel.example  </td>
      <td>  Scale  </td>
      <td>  $28,500  </td>
      <td>  APAC  </td>
    </tr>
    <tr>
      <td>  Bramble Studio  </td>
      <td>  claire@bramble.example  </td>
      <td>  Starter  </td>
      <td>  $3,600  </td>
      <td>  EU-Central  </td>
    </tr>
    <tr>
      <td>  Vantage Ops  </td>
      <td>  dev@vantageops.example  </td>
      <td>  Credit Adjustment  </td>
      <td>  ($1,200)  </td>
      <td>  US-East  </td>
    </tr>
  </tbody>
</table>`,
};

const state = {
  activeSample: 'ecommerce',
  headers: [],
  rows: [],
  transformsApplied: [],
};

const els = {
  rawInput: document.getElementById('raw-input'),
  previewTable: document.getElementById('preview-table'),
  tableStats: document.getElementById('table-stats'),
  status: document.getElementById('sandbox-status'),
  sampleButtons: Array.from(document.querySelectorAll('[data-sample]')),
  btnReset: document.getElementById('btn-reset'),
  btnParse: document.getElementById('btn-parse'),
  btnClean: document.getElementById('btn-clean'),
  btnCurrency: document.getElementById('btn-currency'),
  btnDedupe: document.getElementById('btn-dedupe'),
  btnCopyTsv: document.getElementById('btn-copy-tsv'),
  btnCopyMd: document.getElementById('btn-copy-md'),
  btnExportCsv: document.getElementById('btn-export-csv'),
  btnExportXlsx: document.getElementById('btn-export-xlsx'),
};

function setStatus(message, isError = false) {
  if (!els.status) return;
  els.status.textContent = message;
  els.status.classList.toggle('error', isError);
}

/**
 * Parse RFC-4180 CSV text into { headers, rows }.
 * @param {string} text
 * @returns {{ headers: string[], rows: string[][] }}
 */
function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const input = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((cell) => cell !== ''));
  if (nonEmpty.length === 0) {
    return { headers: [], rows: [] };
  }

  const maxCols = Math.max(...nonEmpty.map((r) => r.length));
  const padded = nonEmpty.map((r) => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push('');
    return copy;
  });

  return {
    headers: padded[0],
    rows: padded.slice(1),
  };
}

/**
 * Parse an HTML <table> fragment via DOMParser and normalize spans via normalizeTableMatrix.
 * @param {string} html
 * @returns {{ headers: string[], rows: string[][] }}
 */
function parseHtmlTable(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tableEl = doc.querySelector('table');
  if (!tableEl) {
    throw new Error('No <table> element found in pasted HTML.');
  }

  const trList = Array.from(tableEl.querySelectorAll('tr'));
  let firstNonEmptyRowCells = null;
  const rawMatrix = trList
    .map((tr) => {
      const cells = Array.from(tr.children).filter(
        (el) => el.tagName === 'TH' || el.tagName === 'TD'
      );
      if (cells.length > 0 && !firstNonEmptyRowCells) {
        firstNonEmptyRowCells = cells;
      }
      return cells.map((cell) => ({
        text: cell.textContent ?? '',
        colspan: Math.max(1, Number.parseInt(cell.getAttribute('colspan') || '1', 10) || 1),
        rowspan: Math.max(1, Number.parseInt(cell.getAttribute('rowspan') || '1', 10) || 1),
      }));
    })
    .filter((row) => row.length > 0);

  if (rawMatrix.length === 0) {
    return { headers: [], rows: [] };
  }

  const hasHeaderRow =
    Boolean(tableEl.querySelector('thead tr')) ||
    Boolean(firstNonEmptyRowCells && firstNonEmptyRowCells.every((cell) => cell.tagName === 'TH'));

  const normalized = normalizeTableMatrix(rawMatrix);
  return extractHeaderAndRows(normalized, hasHeaderRow);
}

function parseInput() {
  const raw = (els.rawInput?.value ?? '').trim();
  if (!raw) {
    state.headers = [];
    state.rows = [];
    renderTable();
    setStatus('Paste an HTML <table> or CSV snippet to preview.', true);
    return;
  }

  try {
    const looksLikeHtml = /<(?:table|tr|th|td)\b/i.test(raw);
    const parsed = looksLikeHtml ? parseHtmlTable(raw) : parseCsvText(raw);
    state.headers = parsed.headers;
    state.rows = parsed.rows;
    state.transformsApplied = [];
    renderTable();
    setStatus(
      `Parsed ${state.rows.length} data rows × ${state.headers.length} columns (${looksLikeHtml ? 'HTML' : 'CSV'}).`
    );
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Unable to parse input.', true);
  }
}

function renderTable() {
  if (!els.previewTable || !els.tableStats) return;
  const thead = els.previewTable.querySelector('thead');
  const tbody = els.previewTable.querySelector('tbody');
  thead.textContent = '';
  tbody.textContent = '';

  const colCount = state.headers.length;
  const rowCount = state.rows.length;
  els.tableStats.textContent = `${rowCount} rows × ${colCount} cols`;

  if (colCount === 0) {
    return;
  }

  const headTr = document.createElement('tr');
  for (const h of state.headers) {
    const th = document.createElement('th');
    th.textContent = String(h ?? '');
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);

  for (const row of state.rows) {
    const tr = document.createElement('tr');
    for (let c = 0; c < colCount; c += 1) {
      const td = document.createElement('td');
      td.textContent = row[c] === null || row[c] === undefined ? '' : String(row[c]);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function runTransform(transforms, label) {
  if (state.headers.length === 0) {
    parseInput();
    if (state.headers.length === 0) return;
  }
  const beforeRows = state.rows.length;
  const result = applyTransforms(state.headers, state.rows, transforms);
  state.headers = result.headers;
  state.rows = result.rows;
  state.transformsApplied.push(label);
  renderTable();

  if (result.errors && result.errors.length > 0) {
    setStatus(result.errors[0].message, true);
    return;
  }
  const diff = beforeRows - state.rows.length;
  const extra = diff > 0 ? ` (${diff} duplicate row${diff === 1 ? '' : 's'} removed)` : '';
  setStatus(`Applied: ${label}${extra}.`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text, formatLabel) {
  try {
    await navigator.clipboard.writeText(text);
    setStatus(`Copied ${state.rows.length} rows as ${formatLabel} to clipboard.`);
  } catch {
    setStatus('Clipboard permission unavailable in this context. Use Export .csv or .xlsx.', true);
  }
}

function loadSample(key) {
  if (!SAMPLES[key] || !els.rawInput) return;
  state.activeSample = key;
  els.rawInput.value = SAMPLES[key];
  for (const btn of els.sampleButtons) {
    btn.classList.toggle('active', btn.dataset.sample === key);
  }
  parseInput();
}

function applyStoreButtonEmphasis() {
  const firefoxBtn = document.querySelector('[data-store-link="firefox"]');
  const edgeBtn = document.querySelector('[data-store-link="edge"]');
  if (!firefoxBtn || !edgeBtn) return;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isEdge = /\bEdg\//.test(ua);
  const isFirefox = /\bFirefox\//.test(ua);

  if (isEdge && !isFirefox) {
    firefoxBtn.classList.remove('btn-primary');
    firefoxBtn.classList.add('btn-secondary');
    edgeBtn.classList.remove('btn-secondary');
    edgeBtn.classList.add('btn-primary');
  } else if (isFirefox) {
    firefoxBtn.classList.remove('btn-secondary');
    firefoxBtn.classList.add('btn-primary');
    edgeBtn.classList.remove('btn-primary');
    edgeBtn.classList.add('btn-secondary');
  }
}

function wireExternalLink(el, url) {
  el.setAttribute('href', url);
  el.setAttribute('target', '_blank');
  el.setAttribute('rel', 'noopener noreferrer');
}

function wireDynamicConfigLinks() {
  applyStoreButtonEmphasis();

  const storeStatusNote = document.getElementById('store-status-note');
  const morReassurance = document.getElementById('mor-reassurance');
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const storeUrls = {
    firefox: typeof CONFIG?.FIREFOX_STORE_URL === 'string' ? CONFIG.FIREFOX_STORE_URL.trim() : '',
    edge: typeof CONFIG?.EDGE_STORE_URL === 'string' ? CONFIG.EDGE_STORE_URL.trim() : '',
  };

  for (const el of document.querySelectorAll('[data-store-link]')) {
    const targetStore = el.getAttribute('data-store-link') || '';
    const url = storeUrls[targetStore] || '';
    if (url) {
      wireExternalLink(el, url);
    } else {
      el.setAttribute('href', '#demo');
      el.addEventListener('click', (event) => {
        event.preventDefault();
        if (storeStatusNote) {
          storeStatusNote.textContent =
            'Store package ready for submission. Try the full TableForge engine in the sandbox below.';
        }
        document.getElementById('demo')?.scrollIntoView({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      });
    }
  }

  const checkoutUrl = typeof CONFIG?.CHECKOUT_URL === 'string' ? CONFIG.CHECKOUT_URL.trim() : '';
  const hasLiveCheckout = Boolean(checkoutUrl) && !checkoutUrl.endsWith('#pricing');

  for (const el of document.querySelectorAll('[data-checkout-link]')) {
    if (hasLiveCheckout) {
      wireExternalLink(el, checkoutUrl);
    } else {
      el.setAttribute('href', '#pricing');
      el.addEventListener('click', (event) => {
        event.preventDefault();
        const target = morReassurance || storeStatusNote;
        if (target) {
          target.textContent =
            'Dodo Payments checkout link pending activation. See SETUP_CHECKLIST.md to connect payouts.';
        }
      });
    }
  }
}

function initSandbox() {
  if (!els.rawInput) return;

  for (const btn of els.sampleButtons) {
    btn.addEventListener('click', () => loadSample(btn.dataset.sample));
  }

  els.btnReset?.addEventListener('click', () => loadSample(state.activeSample));
  els.btnParse?.addEventListener('click', parseInput);

  els.btnClean?.addEventListener('click', () => {
    runTransform([{ type: 'trim' }], 'Trim & Normalize Whitespace');
  });

  els.btnCurrency?.addEventListener('click', () => {
    const steps = state.headers.map((_, columnIndex) => ({
      type: 'stripCurrency',
      columnIndex,
    }));
    runTransform(steps, 'Strip Currency Symbols & Formatting');
  });

  els.btnDedupe?.addEventListener('click', () => {
    runTransform([{ type: 'dedupeRows' }], 'Deduplicate Exact Rows');
  });

  els.btnCopyTsv?.addEventListener('click', () => {
    if (state.headers.length === 0) return;
    copyText(toTsv(state.headers, state.rows), 'TSV');
  });

  els.btnCopyMd?.addEventListener('click', () => {
    if (state.headers.length === 0) return;
    copyText(toMarkdown(state.headers, state.rows), 'Markdown');
  });

  els.btnExportCsv?.addEventListener('click', () => {
    if (state.headers.length === 0) return;
    const csv = toCsv(state.headers, state.rows, { bom: true, neutralizeFormulas: true });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, `tableforge-${state.activeSample}.csv`);
    setStatus(`Downloaded tableforge-${state.activeSample}.csv (${state.rows.length} rows).`);
  });

  els.btnExportXlsx?.addEventListener('click', () => {
    if (state.headers.length === 0) return;
    const sheetName = state.activeSample === 'saas' ? 'SaaS Leads' : 'Ecommerce Pricing';
    const xlsxBytes = buildXlsx([
      {
        name: sheetName,
        headers: state.headers,
        rows: state.rows,
      },
      {
        name: 'Export Summary',
        headers: ['Metric', 'Value'],
        rows: [
          ['Source Sample', state.activeSample],
          ['Data Rows', String(state.rows.length)],
          ['Columns', String(state.headers.length)],
          ['Transforms Applied', state.transformsApplied.join(' -> ') || 'None'],
          ['Generated By', `${CONFIG.PRODUCT_NAME} v${CONFIG.VERSION}`],
        ],
      },
    ]);
    const blob = new Blob([xlsxBytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    downloadBlob(blob, `tableforge-${state.activeSample}.xlsx`);
    setStatus(`Downloaded multi-sheet workbook tableforge-${state.activeSample}.xlsx.`);
  });

  wireDynamicConfigLinks();
  loadSample('ecommerce');
}

function initCheckoutReturnBanner() {
  const banner = document.getElementById('checkout-return-banner');
  if (!banner) return;

  const params = new URLSearchParams(location.search);
  if (params.get('status') !== 'succeeded') {
    return;
  }

  const copyWrap = document.createElement('div');
  copyWrap.className = 'checkout-return-copy';

  const title = document.createElement('strong');
  title.textContent = 'Payment confirmed — thank you for upgrading to TableForge Pro Lifetime!';

  const licenseKey = (params.get('license_key') || '').trim();
  const sub = document.createElement('span');
  sub.textContent = licenseKey
    ? 'Copy your license key below and paste it into the TableForge extension popup (Pro License) to activate.'
    : 'Check your email from Dodo Payments for your license key and tax receipt, then paste it into the TableForge extension popup.';

  copyWrap.appendChild(title);
  copyWrap.appendChild(sub);

  const nodes = [copyWrap];

  if (licenseKey) {
    const keyBox = document.createElement('div');
    keyBox.className = 'checkout-return-key-box';

    const keyCode = document.createElement('code');
    keyCode.className = 'checkout-return-key';
    keyCode.textContent = licenseKey;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-primary btn-sm';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(licenseKey);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => {
          copyBtn.textContent = 'Copy';
        }, 2000);
      } catch {
        copyBtn.textContent = 'Select & Copy';
      }
    });

    keyBox.appendChild(keyCode);
    keyBox.appendChild(copyBtn);
    nodes.push(keyBox);
  }

  banner.replaceChildren(...nodes);
  banner.classList.remove('hidden');
}

initCheckoutReturnBanner();
initSandbox();
