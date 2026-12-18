import { CONFIG } from './core/config.js';
import { dedupeCapturedRows } from './core/table-normalizer.js';
import { applyTransforms } from './core/cleaner.js';
import { toCsv, toTsv, toMarkdown, toJson, toSqlInsert } from './core/exporters.js';
import { buildXlsx } from './core/xlsx-writer.js';
import { buildZip } from './core/crc32-zip.js';
import {
  activateLicense,
  validateLicense,
  deactivateLicense,
  isProActive,
  needsRevalidation,
} from './core/license.js';

const api = globalThis.browser ?? globalThis.chrome;
const LICENSE_STORAGE_KEY = 'tf_license';
const RECIPES_STORAGE_KEY = 'tf_recipes';
const PREVIEW_ROW_LIMIT = 50;

const state = {
  mode: 'popup',
  tabId: null,
  tabUrl: '',
  domain: '',
  candidates: [],
  activeCandidateId: null,
  hiddenColumns: new Set(),
  transforms: [],
  searchQuery: '',
  nextSelector: '',
  nextLabel: '',
  harvesting: false,
  harvestStopRequested: false,
  licenseRecord: null,
  recipes: [],
};

const el = {
  statusBadge: document.getElementById('status-badge'),
  btnSidePanel: document.getElementById('btn-side-panel'),
  btnOpenLicense: document.getElementById('btn-open-license'),
  toastBanner: document.getElementById('toast-banner'),
  btnPickElement: document.getElementById('btn-pick-element'),
  btnRescan: document.getElementById('btn-rescan'),
  candidateChips: document.getElementById('candidate-chips'),
  targetEmpty: document.getElementById('target-empty'),
  searchInput: document.getElementById('search-input'),
  previewMeta: document.getElementById('preview-meta'),
  columnChips: document.getElementById('column-chips'),
  previewThead: document.getElementById('preview-thead'),
  previewTbody: document.getElementById('preview-tbody'),
  previewEmpty: document.getElementById('preview-empty'),
  btnCopyTsv: document.getElementById('btn-copy-tsv'),
  btnCopyMd: document.getElementById('btn-copy-md'),
  btnCopyJson: document.getElementById('btn-copy-json'),
  btnDownloadCsv: document.getElementById('btn-download-csv'),
  proPricePill: document.getElementById('pro-price-pill'),
  tabButtons: Array.from(document.querySelectorAll('.tab-btn')),
  tabPanels: Array.from(document.querySelectorAll('.tab-panel')),
  btnDownloadXlsx: document.getElementById('btn-download-xlsx'),
  btnDownloadAllXlsx: document.getElementById('btn-download-all-xlsx'),
  btnDownloadSql: document.getElementById('btn-download-sql'),
  btnDownloadZip: document.getElementById('btn-download-zip'),
  proInlineUpsell: document.getElementById('pro-inline-upsell'),
  proUpsellTitle: document.getElementById('pro-upsell-title'),
  proUpsellContext: document.getElementById('pro-upsell-context'),
  inlineBuyPro: document.getElementById('inline-buy-pro'),
  btnInlineEnterKey: document.getElementById('btn-inline-enter-key'),
  btnInlineFreeCsv: document.getElementById('btn-inline-free-csv'),
  btnInlineDismiss: document.getElementById('btn-inline-dismiss'),
  btnPickNext: document.getElementById('btn-pick-next'),
  nextSelectorDisplay: document.getElementById('next-selector-display'),
  harvestMaxPages: document.getElementById('harvest-max-pages'),
  harvestDelayMs: document.getElementById('harvest-delay-ms'),
  btnStartHarvest: document.getElementById('btn-start-harvest'),
  btnStopHarvest: document.getElementById('btn-stop-harvest'),
  harvestProgress: document.getElementById('harvest-progress'),
  cleanerColumn: document.getElementById('cleaner-column'),
  cleanerStepsBadge: document.getElementById('cleaner-steps-badge'),
  btnCleanTrim: document.getElementById('btn-clean-trim'),
  btnCleanCurrency: document.getElementById('btn-clean-currency'),
  btnCleanDedupe: document.getElementById('btn-clean-dedupe'),
  btnCleanReset: document.getElementById('btn-clean-reset'),
  regexPattern: document.getElementById('regex-pattern'),
  regexFlags: document.getElementById('regex-flags'),
  regexReplace: document.getElementById('regex-replace'),
  btnCleanRegex: document.getElementById('btn-clean-regex'),
  renameColInput: document.getElementById('rename-col-input'),
  btnCleanRename: document.getElementById('btn-clean-rename'),
  cleanerError: document.getElementById('cleaner-error'),
  recipeNameInput: document.getElementById('recipe-name-input'),
  btnSaveRecipe: document.getElementById('btn-save-recipe'),
  recipeList: document.getElementById('recipe-list'),
  btnExportRecipes: document.getElementById('btn-export-recipes'),
  inputImportRecipes: document.getElementById('input-import-recipes'),
  licenseModal: document.getElementById('license-modal'),
  btnCloseLicense: document.getElementById('btn-close-license'),
  linkBuyPro: document.getElementById('link-buy-pro'),
  licenseKeyInput: document.getElementById('license-key-input'),
  btnActivateLicense: document.getElementById('btn-activate-license'),
  btnDeactivateLicense: document.getElementById('btn-deactivate-license'),
  licenseStatusMsg: document.getElementById('license-status-msg'),
};

let toastTimer = null;

/**
 * Show a temporary status or error banner at the top of the panel.
 * @param {string} message
 * @param {boolean} [isError=false]
 */
function showToast(message, isError = false) {
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  el.toastBanner.textContent = message;
  el.toastBanner.classList.remove('hidden', 'toast-error');
  if (isError) {
    el.toastBanner.classList.add('toast-error');
  }
  toastTimer = setTimeout(() => {
    el.toastBanner.classList.add('hidden');
  }, 3200);
}

/**
 * Convert a Uint8Array into Base64 safely in browser contexts.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Sleep helper for multi-page harvest pacing.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sanitize a base filename for downloads.
 * @param {string} raw
 * @returns {string}
 */
function safeFilenameBase(raw) {
  const cleaned = String(raw || 'tableforge-export')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'tableforge-export';
}

/**
 * Trigger file download via the background worker.
 * @param {{ filename: string, mimeType: string, text?: string, bytes?: Uint8Array }} opts
 */
async function triggerDownload({ filename, mimeType, text, bytes }) {
  const payload =
    bytes instanceof Uint8Array
      ? {
          type: 'DOWNLOAD_BASE64',
          filename,
          mimeType,
          base64: bytesToBase64(bytes),
        }
      : {
          type: 'DOWNLOAD_TEXT',
          filename,
          mimeType,
          text: String(text ?? ''),
        };

  const res = await api.runtime.sendMessage(payload);
  if (!res?.ok) {
    throw new Error(res?.error || 'Download failed.');
  }
}

/**
 * Copy text to clipboard cleanly with execCommand fallback.
 * @param {string} text
 * @param {string} label
 */
async function copyToClipboard(text, label) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!copied) {
      throw new Error(`Failed to copy ${label} to clipboard.`);
    }
  }
  showToast(`Copied ${label} to clipboard.`);
}

/**
 * Resolve the currently active browser tab.
 * @returns {Promise<chrome.tabs.Tab | null>}
 */
async function getActiveTab() {
  if (!api?.tabs?.query) {
    throw new Error('Open TableForge from the browser toolbar to scan the active tab.');
  }
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  return Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
}

/**
 * Ensure the content script is injected in the active tab, then send a message.
 * @param {Record<string, any>} message
 * @returns {Promise<Record<string, any>>}
 */
async function sendToActiveTab(message) {
  const tab = await getActiveTab();
  if (!tab || !Number.isInteger(tab.id)) {
    throw new Error('No active browser tab found.');
  }
  state.tabId = tab.id;
  state.tabUrl = tab.url || '';
  try {
    state.domain = tab.url ? new URL(tab.url).hostname : '';
  } catch {
    state.domain = '';
  }

  try {
    return await api.tabs.sendMessage(tab.id, message);
  } catch {
    const ensured = await api.runtime.sendMessage({
      type: 'ENSURE_CONTENT_SCRIPT',
      tabId: tab.id,
    });
    if (!ensured?.ok) {
      throw new Error(ensured?.error || 'Cannot access this page (try a standard http/https tab).');
    }
    return await api.tabs.sendMessage(tab.id, message);
  }
}

/**
 * Request optional host permission on explicit user click when needed for pagination.
 * @returns {Promise<boolean>}
 */
async function ensureOptionalHostPermission() {
  if (!api?.permissions || typeof api.permissions.request !== 'function') {
    return true;
  }

  let origins = ['*://*/*'];
  if (state.tabUrl && /^https?:\/\//i.test(state.tabUrl)) {
    try {
      const origin = new URL(state.tabUrl).origin;
      origins = [`${origin}/*`];
    } catch {
      origins = ['*://*/*'];
    }
  }

  try {
    const alreadyGranted = await api.permissions.contains({ origins });
    if (alreadyGranted) {
      return true;
    }
    return await api.permissions.request({ origins });
  } catch {
    return false;
  }
}

/**
 * Return the currently selected candidate object.
 * @returns {Record<string, any> | null}
 */
function getActiveCandidate() {
  return state.candidates.find((c) => c.id === state.activeCandidateId) ?? null;
}

/**
 * Compute cleaned + column-filtered headers and rows for the active candidate.
 * @returns {{ headers: string[], rows: unknown[][], visibleHeaders: string[], visibleRows: unknown[][], errors: Array<{ index: number, type: string, message: string }> }}
 */
function getProcessedDataset() {
  const candidate = getActiveCandidate();
  if (!candidate) {
    return { headers: [], rows: [], visibleHeaders: [], visibleRows: [], errors: [] };
  }

  const cleaned = applyTransforms(candidate.headers, candidate.rows, state.transforms);
  const visibleIndices = [];
  for (let i = 0; i < cleaned.headers.length; i++) {
    if (!state.hiddenColumns.has(i)) {
      visibleIndices.push(i);
    }
  }

  const visibleHeaders = visibleIndices.map((i) => cleaned.headers[i]);
  const visibleRows = cleaned.rows.map((row) => visibleIndices.map((i) => row[i] ?? ''));

  return {
    headers: cleaned.headers,
    rows: cleaned.rows,
    visibleHeaders,
    visibleRows,
    errors: cleaned.errors,
  };
}

/**
 * Update Pro status badges and license modal state.
 */
function renderLicenseStatus() {
  const pro = isProActive(state.licenseRecord);
  if (pro) {
    el.statusBadge.textContent = 'Pro Lifetime';
    el.statusBadge.classList.remove('badge-free');
    el.statusBadge.classList.add('badge-pro');
    el.proPricePill.textContent = 'Unlocked';
    el.btnDeactivateLicense.classList.remove('hidden');
    el.proInlineUpsell.classList.add('hidden');
    el.licenseStatusMsg.textContent = 'Pro Lifetime license is active on this browser.';
  } else {
    el.statusBadge.textContent = 'Free Forever';
    el.statusBadge.classList.remove('badge-pro');
    el.statusBadge.classList.add('badge-free');
    el.proPricePill.textContent = `${CONFIG.PRICE_LABEL}`;
    el.btnDeactivateLicense.classList.add('hidden');
    if (state.licenseRecord?.lastError) {
      el.licenseStatusMsg.textContent = state.licenseRecord.lastError;
    } else {
      el.licenseStatusMsg.textContent = 'Free exports are unlimited. Activate a license key to unlock Pro tools.';
    }
  }
}

/**
 * Reveal the contextual inline Pro upgrade banner tailored to the requested feature.
 * @param {string} [featureLabel='Pro tools']
 */
function showInlineProUpsell(featureLabel = 'Pro tools') {
  const cand = getActiveCandidate();
  const ds = getProcessedDataset();
  const rowCount = ds.visibleRows.length;
  const colCount = ds.visibleHeaders.length;
  const scopeText = cand
    ? rowCount > 0
      ? `for this ${rowCount}-row table`
      : 'for this table'
    : 'across your extracted tables';

  el.proUpsellTitle.textContent = `Unlock ${featureLabel} ${scopeText}`;
  el.proUpsellContext.textContent =
    cand && rowCount > 0
      ? `${rowCount} rows and ${colCount} columns ready. Free CSV, TSV, Markdown, and JSON exports remain unlimited.`
      : 'Free CSV, TSV, Markdown, and JSON exports remain unlimited without an account.';
  el.inlineBuyPro.href = CONFIG.CHECKOUT_URL;
  el.proInlineUpsell.classList.remove('hidden');
  el.proInlineUpsell.scrollIntoView({ behavior: 'auto', block: 'nearest' });
}

/**
 * Guard Pro features cleanly and reveal the inline contextual upgrade prompt if not licensed.
 * @param {string} [featureLabel='Pro tools']
 * @returns {boolean}
 */
function requirePro(featureLabel = 'Pro tools') {
  if (isProActive(state.licenseRecord)) {
    return true;
  }
  showInlineProUpsell(featureLabel);
  return false;
}

/**
 * Open or close the Pro license modal.
 * @param {string} [hintMessage]
 */
function openLicenseModal(hintMessage) {
  el.linkBuyPro.href = CONFIG.CHECKOUT_URL;
  if (hintMessage) {
    el.licenseStatusMsg.textContent = hintMessage;
  } else {
    renderLicenseStatus();
  }
  if (state.licenseRecord?.key && !el.licenseKeyInput.value) {
    el.licenseKeyInput.value = state.licenseRecord.key;
  }
  el.licenseModal.classList.remove('hidden');
}

function closeLicenseModal() {
  el.licenseModal.classList.add('hidden');
}

/**
 * Render detected target candidate chips with hover-to-highlight.
 */
function renderCandidateChips() {
  const nodes = state.candidates.map((cand, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip' + (cand.id === state.activeCandidateId ? ' active' : '');
    btn.title = cand.selectorHint || cand.label;

    const kindSpan = document.createElement('span');
    kindSpan.className = 'chip-kind';
    kindSpan.textContent = cand.kind === 'list' ? 'List' : 'Table';

    const labelSpan = document.createElement('span');
    labelSpan.textContent = `#${idx + 1} • ${cand.rowsCount}×${cand.colsCount}`;

    btn.appendChild(kindSpan);
    btn.appendChild(labelSpan);

    btn.addEventListener('click', () => {
      state.activeCandidateId = cand.id;
      state.hiddenColumns.clear();
      state.transforms = [];
      renderAll();
    });

    btn.addEventListener('mouseenter', () => {
      sendToActiveTab({ type: 'HIGHLIGHT', id: cand.id, scroll: true }).catch(() => {});
    });

    btn.addEventListener('mouseleave', () => {
      sendToActiveTab({ type: 'CLEAR_HIGHLIGHT' }).catch(() => {});
    });

    return btn;
  });

  el.candidateChips.replaceChildren(...nodes);
  el.targetEmpty.classList.toggle('hidden', state.candidates.length > 0);
}

/**
 * Render column visibility toggle chips and cleaner column selector options.
 * @param {string[]} headers
 */
function renderColumnControls(headers) {
  const chips = headers.map((header, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isHidden = state.hiddenColumns.has(idx);
    btn.className = 'chip' + (isHidden ? ' col-hidden' : '');
    btn.textContent = header;
    btn.title = isHidden ? 'Click to show column' : 'Click to hide column';
    btn.addEventListener('click', () => {
      if (state.hiddenColumns.has(idx)) {
        state.hiddenColumns.delete(idx);
      } else {
        state.hiddenColumns.add(idx);
      }
      renderPreviewAndCleaner();
    });
    return btn;
  });
  el.columnChips.replaceChildren(...chips);

  const prevSelected = el.cleanerColumn.value;
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All Columns';
  const colOpts = headers.map((header, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `${idx + 1}: ${header}`;
    return opt;
  });
  el.cleanerColumn.replaceChildren(allOpt, ...colOpts);
  if (prevSelected && Array.from(el.cleanerColumn.options).some((o) => o.value === prevSelected)) {
    el.cleanerColumn.value = prevSelected;
  }
}

/**
 * Render the preview table (top 50 rows while exporting all rows) and cleaner status.
 */
function renderPreviewAndCleaner() {
  const dataset = getProcessedDataset();
  renderColumnControls(dataset.headers);

  el.cleanerStepsBadge.textContent = `${state.transforms.length} step${state.transforms.length === 1 ? '' : 's'}`;
  if (dataset.errors.length > 0) {
    el.cleanerError.textContent = dataset.errors.map((e) => e.message).join(' | ');
    el.cleanerError.classList.remove('hidden');
  } else {
    el.cleanerError.textContent = '';
    el.cleanerError.classList.add('hidden');
  }

  if (!getActiveCandidate() || dataset.visibleHeaders.length === 0) {
    el.previewThead.replaceChildren();
    el.previewTbody.replaceChildren();
    el.previewEmpty.classList.remove('hidden');
    el.previewMeta.textContent = '0 rows × 0 cols';
    return;
  }

  el.previewEmpty.classList.add('hidden');

  const query = state.searchQuery.trim().toLowerCase();
  const filteredRows = query
    ? dataset.visibleRows.filter((row) =>
        row.some((cell) => String(cell ?? '').toLowerCase().includes(query))
      )
    : dataset.visibleRows;

  const shownRows = filteredRows.slice(0, PREVIEW_ROW_LIMIT);
  const totalCount = dataset.visibleRows.length;
  el.previewMeta.textContent =
    query
      ? `Showing ${shownRows.length}/${filteredRows.length} filtered (${totalCount} total) × ${dataset.visibleHeaders.length} cols`
      : totalCount > PREVIEW_ROW_LIMIT
        ? `Showing top ${PREVIEW_ROW_LIMIT} of ${totalCount} rows × ${dataset.visibleHeaders.length} cols`
        : `${totalCount} rows × ${dataset.visibleHeaders.length} cols`;

  const headTr = document.createElement('tr');
  for (const h of dataset.visibleHeaders) {
    const th = document.createElement('th');
    th.textContent = h;
    th.title = h;
    headTr.appendChild(th);
  }
  el.previewThead.replaceChildren(headTr);

  const bodyRows = shownRows.map((row) => {
    const tr = document.createElement('tr');
    for (let c = 0; c < dataset.visibleHeaders.length; c++) {
      const td = document.createElement('td');
      const val = row[c] === null || row[c] === undefined ? '' : String(row[c]);
      td.textContent = val;
      td.title = val;
      tr.appendChild(td);
    }
    return tr;
  });
  el.previewTbody.replaceChildren(...bodyRows);
}

/**
 * Render the saved site recipes list cleanly using DOM nodes.
 */
function renderRecipes() {
  if (!Array.isArray(state.recipes) || state.recipes.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted-note';
    empty.textContent = 'No saved recipes yet.';
    el.recipeList.replaceChildren(empty);
    return;
  }

  const sorted = [...state.recipes].sort((a, b) => {
    const aMatch = a.domain === state.domain ? 0 : 1;
    const bMatch = b.domain === state.domain ? 0 : 1;
    return aMatch - bMatch || (b.createdAt || 0) - (a.createdAt || 0);
  });

  const nodes = sorted.map((recipe) => {
    const row = document.createElement('div');
    row.className = 'recipe-item';

    const meta = document.createElement('div');
    meta.className = 'recipe-meta';

    const name = document.createElement('span');
    name.className = 'recipe-name';
    name.textContent = recipe.name || recipe.domain || 'Recipe';

    const dom = document.createElement('span');
    dom.className = 'recipe-domain';
    const stepCount = Array.isArray(recipe.transforms) ? recipe.transforms.length : 0;
    dom.textContent = `${recipe.domain || 'any'} • ${stepCount} clean steps`;

    meta.appendChild(name);
    meta.appendChild(dom);

    const actions = document.createElement('div');
    actions.className = 'inline-actions';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'btn btn-secondary btn-sm';
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', () => {
      if (!requirePro('Saved Site Recipes')) return;
      if (recipe.selectorHint) {
        const match = state.candidates.find((c) => c.selectorHint === recipe.selectorHint);
        if (match) {
          state.activeCandidateId = match.id;
        }
      }
      state.transforms = Array.isArray(recipe.transforms) ? [...recipe.transforms] : [];
      state.hiddenColumns = new Set(Array.isArray(recipe.hiddenColumns) ? recipe.hiddenColumns : []);
      if (recipe.nextSelector) {
        state.nextSelector = recipe.nextSelector;
        el.nextSelectorDisplay.textContent = recipe.nextSelector;
      }
      renderAll();
      showToast(`Applied recipe "${recipe.name}".`);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      state.recipes = state.recipes.filter((r) => r.id !== recipe.id);
      await api.storage.local.set({ [RECIPES_STORAGE_KEY]: state.recipes });
      renderRecipes();
      showToast('Recipe deleted.');
    });

    actions.appendChild(applyBtn);
    actions.appendChild(delBtn);

    row.appendChild(meta);
    row.appendChild(actions);
    return row;
  });

  el.recipeList.replaceChildren(...nodes);
}

function renderAll() {
  renderLicenseStatus();
  renderCandidateChips();
  renderPreviewAndCleaner();
  renderRecipes();
}

/**
 * Merge a freshly picked candidate into candidates list and select it.
 * @param {Record<string, any>} candidate
 */
function upsertPickedCandidate(candidate) {
  if (!candidate) return;
  const idx = state.candidates.findIndex(
    (c) => c.selectorHint && candidate.selectorHint && c.selectorHint === candidate.selectorHint
  );
  if (idx >= 0) {
    state.candidates[idx] = candidate;
  } else {
    state.candidates.unshift(candidate);
  }
  state.activeCandidateId = candidate.id;
  state.hiddenColumns.clear();
  state.transforms = [];
  renderAll();
}

/**
 * Scan the active page for tables and repeating lists.
 */
async function scanActivePage() {
  try {
    const res = await sendToActiveTab({ type: 'SCAN_PAGE' });
    if (!res?.ok) {
      throw new Error(res?.error || 'Scan failed.');
    }
    state.candidates = Array.isArray(res.candidates) ? res.candidates : [];
    state.domain = res.domain || state.domain;
    if (!state.candidates.some((c) => c.id === state.activeCandidateId)) {
      state.activeCandidateId = state.candidates[0]?.id ?? null;
      state.hiddenColumns.clear();
      state.transforms = [];
    }
    renderAll();
  } catch (err) {
    state.candidates = [];
    state.activeCandidateId = null;
    renderAll();
    showToast(err instanceof Error ? err.message : 'Unable to scan this page.', true);
  }
}

/**
 * Consume any pending picker payload saved while popup was closed.
 */
async function consumePendingPickerStorage() {
  const store = api?.storage?.local;
  if (!store) return;

  try {
    const stored = await store.get(['tf_picker_result', 'tf_next_button_result']);
    if (stored?.tf_picker_result) {
      await store.remove('tf_picker_result');
      if (stored.tf_picker_result.ok && stored.tf_picker_result.candidate) {
        upsertPickedCandidate(stored.tf_picker_result.candidate);
        showToast('Extracted picked element.');
      } else if (stored.tf_picker_result.error) {
        showToast(stored.tf_picker_result.error, true);
      }
    }
    if (stored?.tf_next_button_result?.selector) {
      await store.remove('tf_next_button_result');
      state.nextSelector = stored.tf_next_button_result.selector;
      state.nextLabel = stored.tf_next_button_result.label || state.nextSelector;
      el.nextSelectorDisplay.textContent = state.nextSelector;
      showToast('Next pagination button saved.');
    }
  } catch {
    // Ignore storage read issues
  }
}

/**
 * Load license and recipes from storage.local and background-revalidate if due.
 */
async function loadPersistedState() {
  if (!api?.storage?.local) {
    renderLicenseStatus();
    renderRecipes();
    return;
  }
  try {
    const data = await api.storage.local.get([LICENSE_STORAGE_KEY, RECIPES_STORAGE_KEY]);
    state.licenseRecord = data?.[LICENSE_STORAGE_KEY] ?? null;
    state.recipes = Array.isArray(data?.[RECIPES_STORAGE_KEY]) ? data[RECIPES_STORAGE_KEY] : [];
  } catch {
    state.licenseRecord = null;
    state.recipes = [];
  }
  renderLicenseStatus();
  renderRecipes();

  if (isProActive(state.licenseRecord) && needsRevalidation(state.licenseRecord)) {
    const res = await validateLicense(state.licenseRecord);
    if (res?.record) {
      state.licenseRecord = res.record;
      await api.storage.local.set({ [LICENSE_STORAGE_KEY]: res.record });
      renderLicenseStatus();
    }
  }
}

/**
 * Poll a navigating tab until it reaches status === 'complete' plus a brief settle delay.
 * @param {number} tabId
 * @param {number} [timeoutMs=10000]
 * @returns {Promise<boolean>}
 */
async function waitForTabComplete(tabId, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.harvestStopRequested) {
      return false;
    }
    try {
      const tab = await api.tabs.get(tabId);
      if (tab?.status === 'complete') {
        await sleep(300);
        return true;
      }
    } catch {
      return false;
    }
    await sleep(250);
  }
  return false;
}

/**
 * Run Multi-Page Harvest loop across paginated pages (SPA mutations and full-page navigations).
 */
async function runMultiPageHarvest() {
  if (!requirePro('Multi-Page Harvest')) return;
  const active = getActiveCandidate();
  if (!active) {
    showToast('Select or pick a table/list before harvesting.', true);
    return;
  }
  if (!state.nextSelector) {
    showToast('Click "Pick Next Button" first.', true);
    return;
  }

  const permitted = await ensureOptionalHostPermission();
  if (!permitted) {
    showToast('Host permission is required for multi-page harvest.', true);
    return;
  }

  const maxPages = Math.max(1, Math.min(200, parseInt(el.harvestMaxPages.value || '10', 10) || 10));
  const delayMs = Math.max(200, Math.min(30000, parseInt(el.harvestDelayMs.value || '1200', 10) || 1200));

  state.harvesting = true;
  state.harvestStopRequested = false;
  el.btnStartHarvest.classList.add('hidden');
  el.btnStopHarvest.classList.remove('hidden');

  let currentRows = active.rows.map((r) => [...r]);
  let pagesCaptured = 1;
  let prevSignature = '';

  el.harvestProgress.textContent = `Page 1/${maxPages} • ${currentRows.length} rows captured`;

  try {
    for (let page = 2; page <= maxPages; page++) {
      if (state.harvestStopRequested) {
        el.harvestProgress.textContent = `Stopped at page ${pagesCaptured} • ${currentRows.length} total rows`;
        break;
      }

      await sleep(delayMs);
      if (state.harvestStopRequested) {
        el.harvestProgress.textContent = `Stopped at page ${pagesCaptured} • ${currentRows.length} total rows`;
        break;
      }

      let res;
      try {
        res = await sendToActiveTab({
          type: 'CLICK_NEXT',
          selector: state.nextSelector,
          targetSelector: active.selectorHint,
          targetId: active.id,
          targetKind: active.kind,
          prevSignature,
          timeoutMs: Math.max(5000, delayMs + 4000),
        });
      } catch {
        // Full-page navigation unloads the content script; wait for tab load and re-extract.
        const loaded = Number.isInteger(state.tabId)
          ? await waitForTabComplete(state.tabId, 10000)
          : false;
        if (!loaded || state.harvestStopRequested) {
          el.harvestProgress.textContent = `Finished (navigation timed out) • ${currentRows.length} total rows across ${pagesCaptured} pages`;
          break;
        }
        res = await sendToActiveTab({
          type: 'REEXTRACT_TARGET',
          targetSelector: active.selectorHint,
          targetId: active.id,
          targetKind: active.kind,
        });
        if (res?.ok && prevSignature && res.signature === prevSignature) {
          res = { ok: false, error: 'Page content unchanged after navigation' };
        }
      }

      if (!res?.ok || !res.candidate) {
        el.harvestProgress.textContent = `Finished (${res?.error || 'no more pages'}) • ${currentRows.length} total rows across ${pagesCaptured} pages`;
        break;
      }

      prevSignature = res.signature || '';
      const merged = dedupeCapturedRows(currentRows, res.candidate.rows);
      currentRows = merged.rows;
      pagesCaptured = page;

      active.rows = currentRows;
      active.rowsCount = currentRows.length;
      renderCandidateChips();
      renderPreviewAndCleaner();

      el.harvestProgress.textContent = `Page ${page}/${maxPages} • ${currentRows.length} rows (+${merged.addedCount} new)`;

      if (merged.addedCount === 0) {
        el.harvestProgress.textContent = `Finished (no new rows on page ${page}) • ${currentRows.length} total rows`;
        break;
      }
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Multi-page harvest interrupted.', true);
  } finally {
    state.harvesting = false;
    el.btnStartHarvest.classList.remove('hidden');
    el.btnStopHarvest.classList.add('hidden');
  }
}

function bindEvents() {
  el.btnSidePanel.addEventListener('click', async () => {
    if (!api?.runtime?.sendMessage) {
      showToast('Open TableForge from the browser toolbar to use the Side Panel.', true);
      return;
    }
    const res = await api.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
    if (!res?.ok) {
      showToast(res?.error || 'Could not open Side Panel.', true);
    }
  });

  el.btnOpenLicense.addEventListener('click', () => openLicenseModal());
  el.btnCloseLicense.addEventListener('click', closeLicenseModal);
  el.licenseModal.addEventListener('click', (e) => {
    if (e.target === el.licenseModal) {
      closeLicenseModal();
    }
  });

  el.btnActivateLicense.addEventListener('click', async () => {
    const key = el.licenseKeyInput.value.trim();
    el.btnActivateLicense.disabled = true;
    el.licenseStatusMsg.textContent = 'Validating license key...';
    try {
      const res = await activateLicense({ key });
      if (!res.ok || !res.record) {
        el.licenseStatusMsg.textContent = res.error || 'Activation failed.';
        return;
      }
      state.licenseRecord = res.record;
      await api.storage.local.set({ [LICENSE_STORAGE_KEY]: res.record });
      renderLicenseStatus();
      showToast('TableForge Pro Lifetime activated.');
      closeLicenseModal();
    } finally {
      el.btnActivateLicense.disabled = false;
    }
  });

  el.btnDeactivateLicense.addEventListener('click', async () => {
    el.btnDeactivateLicense.disabled = true;
    try {
      await deactivateLicense(state.licenseRecord);
      state.licenseRecord = null;
      el.licenseKeyInput.value = '';
      await api.storage.local.remove(LICENSE_STORAGE_KEY);
      renderLicenseStatus();
      showToast('License deactivated on this browser.');
    } finally {
      el.btnDeactivateLicense.disabled = false;
    }
  });

  el.btnRescan.addEventListener('click', scanActivePage);

  el.btnPickElement.addEventListener('click', async () => {
    try {
      await sendToActiveTab({ type: 'START_PICKER', mode: 'extract' });
      showToast('Click any table or list on the page (Esc to cancel).');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start picker.', true);
    }
  });

  el.searchInput.addEventListener('input', (e) => {
    state.searchQuery = /** @type {HTMLInputElement} */ (e.target).value;
    renderPreviewAndCleaner();
  });

  // Free Exports (Always Unlocked, Unlimited Rows)
  el.btnCopyTsv.addEventListener('click', async () => {
    const ds = getProcessedDataset();
    if (ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    await copyToClipboard(toTsv(ds.visibleHeaders, ds.visibleRows), 'TSV');
  });

  el.btnCopyMd.addEventListener('click', async () => {
    const ds = getProcessedDataset();
    if (ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    await copyToClipboard(toMarkdown(ds.visibleHeaders, ds.visibleRows), 'Markdown');
  });

  el.btnCopyJson.addEventListener('click', async () => {
    const ds = getProcessedDataset();
    if (ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    await copyToClipboard(toJson(ds.visibleHeaders, ds.visibleRows, 'objects'), 'JSON');
  });

  async function exportActiveCsv() {
    const cand = getActiveCandidate();
    const ds = getProcessedDataset();
    if (!cand || ds.visibleHeaders.length === 0) {
      showToast('Nothing to export yet.', true);
      return false;
    }
    try {
      const csv = toCsv(ds.visibleHeaders, ds.visibleRows);
      await triggerDownload({
        filename: `${safeFilenameBase(state.domain || cand.label)}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        text: csv,
      });
      showToast(`Downloaded CSV (${ds.visibleRows.length} rows).`);
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CSV download failed.', true);
      return false;
    }
  }

  el.btnDownloadCsv.addEventListener('click', exportActiveCsv);

  el.btnInlineEnterKey.addEventListener('click', () => openLicenseModal());
  el.btnInlineFreeCsv.addEventListener('click', async () => {
    const ok = await exportActiveCsv();
    if (ok) {
      el.proInlineUpsell.classList.add('hidden');
    }
  });
  el.btnInlineDismiss.addEventListener('click', () => {
    el.proInlineUpsell.classList.add('hidden');
  });

  // Pro Tabs Switching
  el.tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      el.tabButtons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      el.tabPanels.forEach((panel) => {
        panel.classList.toggle('active', panel.id === `tab-${targetTab}`);
      });
    });
  });

  // Pro: Excel & Batch
  el.btnDownloadXlsx.addEventListener('click', async () => {
    if (!requirePro('Excel (.xlsx) export')) return;
    const cand = getActiveCandidate();
    const ds = getProcessedDataset();
    if (!cand || ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    const bytes = buildXlsx([
      {
        name: cand.label || 'Sheet1',
        headers: ds.visibleHeaders,
        rows: ds.visibleRows,
      },
    ]);
    await triggerDownload({
      filename: `${safeFilenameBase(state.domain || cand.label)}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    });
    showToast('Downloaded Excel (.xlsx).');
  });

  el.btnDownloadAllXlsx.addEventListener('click', async () => {
    if (!requirePro('Multi-Sheet Excel (.xlsx) export')) return;
    if (state.candidates.length === 0) return showToast('No tables detected on page.', true);
    const sheets = state.candidates.map((cand, idx) => ({
      name: cand.label || `Table ${idx + 1}`,
      headers: cand.headers,
      rows: cand.rows,
    }));
    const bytes = buildXlsx(sheets);
    await triggerDownload({
      filename: `${safeFilenameBase(state.domain || 'tableforge')}-all-tables.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes,
    });
    showToast(`Downloaded ${sheets.length}-sheet Excel workbook.`);
  });

  el.btnDownloadSql.addEventListener('click', async () => {
    if (!requirePro('SQL INSERT export')) return;
    const cand = getActiveCandidate();
    const ds = getProcessedDataset();
    if (!cand || ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    const sql = toSqlInsert(state.domain || cand.label || 'table_data', ds.visibleHeaders, ds.visibleRows);
    if (!sql) return showToast('Table has no rows to export as SQL.', true);
    await triggerDownload({
      filename: `${safeFilenameBase(state.domain || cand.label)}.sql`,
      mimeType: 'application/sql;charset=utf-8',
      text: sql,
    });
    showToast('Downloaded SQL INSERT file.');
  });

  el.btnDownloadZip.addEventListener('click', async () => {
    if (!requirePro('ZIP bundle export')) return;
    const cand = getActiveCandidate();
    const ds = getProcessedDataset();
    if (!cand || ds.visibleHeaders.length === 0) return showToast('Nothing to export yet.', true);
    const base = safeFilenameBase(state.domain || cand.label);
    const xlsxBytes = buildXlsx([
      { name: cand.label || 'Sheet1', headers: ds.visibleHeaders, rows: ds.visibleRows },
    ]);
    const zipBytes = buildZip([
      { name: `${base}.csv`, data: toCsv(ds.visibleHeaders, ds.visibleRows) },
      { name: `${base}.json`, data: toJson(ds.visibleHeaders, ds.visibleRows, 'objects') },
      { name: `${base}.md`, data: toMarkdown(ds.visibleHeaders, ds.visibleRows) },
      { name: `${base}.xlsx`, data: xlsxBytes },
    ]);
    await triggerDownload({
      filename: `${base}-bundle.zip`,
      mimeType: 'application/zip',
      bytes: zipBytes,
    });
    showToast('Downloaded ZIP bundle (.csv, .json, .md, .xlsx).');
  });

  // Pro: Multi-Page Harvest
  el.btnPickNext.addEventListener('click', async () => {
    if (!requirePro('Multi-Page Harvest')) return;
    const permitted = await ensureOptionalHostPermission();
    if (!permitted) {
      showToast('Host permission is required to pick pagination controls.', true);
      return;
    }
    try {
      await sendToActiveTab({ type: 'START_PICKER', mode: 'nextButton' });
      showToast('Click the Next pagination button on the page.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start Next button picker.', true);
    }
  });

  el.btnStartHarvest.addEventListener('click', runMultiPageHarvest);
  el.btnStopHarvest.addEventListener('click', () => {
    state.harvestStopRequested = true;
  });

  // Pro: Data Cleaner
  const getSelectedCleanerCol = () => {
    const val = el.cleanerColumn.value;
    if (val === 'all') return null;
    const idx = parseInt(val, 10);
    return Number.isInteger(idx) ? idx : null;
  };

  el.btnCleanTrim.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    const colIdx = getSelectedCleanerCol();
    state.transforms.push({ type: 'trim', ...(colIdx !== null ? { columnIndex: colIdx } : {}) });
    renderPreviewAndCleaner();
  });

  el.btnCleanCurrency.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    const ds = getProcessedDataset();
    const colIdx = getSelectedCleanerCol();
    if (colIdx !== null) {
      state.transforms.push({ type: 'stripCurrency', columnIndex: colIdx });
    } else {
      for (let i = 0; i < ds.headers.length; i++) {
        state.transforms.push({ type: 'stripCurrency', columnIndex: i });
      }
    }
    renderPreviewAndCleaner();
  });

  el.btnCleanDedupe.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    const colIdx = getSelectedCleanerCol();
    state.transforms.push({ type: 'dedupeRows', keyColumnIndex: colIdx });
    renderPreviewAndCleaner();
  });

  el.btnCleanRegex.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    const colIdx = getSelectedCleanerCol();
    const pattern = el.regexPattern.value;
    const flags = el.regexFlags.value || 'g';
    const replacement = el.regexReplace.value;
    if (!pattern) return showToast('Enter a regex pattern first.', true);
    const ds = getProcessedDataset();
    if (colIdx !== null) {
      state.transforms.push({ type: 'regexReplace', columnIndex: colIdx, pattern, flags, replacement });
    } else {
      for (let i = 0; i < ds.headers.length; i++) {
        state.transforms.push({ type: 'regexReplace', columnIndex: i, pattern, flags, replacement });
      }
    }
    renderPreviewAndCleaner();
  });

  el.btnCleanRename.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    const colIdx = getSelectedCleanerCol();
    if (colIdx === null) {
      showToast('Select a specific column to rename.', true);
      return;
    }
    const newName = el.renameColInput.value.trim();
    if (!newName) {
      showToast('Enter a new column header name.', true);
      return;
    }
    const ds = getProcessedDataset();
    const indices = ds.headers.map((_, i) => i);
    state.transforms.push({
      type: 'selectColumns',
      indices,
      renamedHeaders: { [colIdx]: newName },
    });
    el.renameColInput.value = '';
    renderPreviewAndCleaner();
  });

  el.btnCleanReset.addEventListener('click', () => {
    if (!requirePro('Data Cleaner')) return;
    state.transforms = [];
    state.hiddenColumns.clear();
    renderPreviewAndCleaner();
    showToast('Reset to raw extracted data.');
  });

  // Pro: Site Recipes
  el.btnSaveRecipe.addEventListener('click', async () => {
    if (!requirePro('Saved Site Recipes')) return;
    const cand = getActiveCandidate();
    const name = el.recipeNameInput.value.trim() || `${state.domain || 'site'} (${cand?.label || 'table'})`;
    const recipe = {
      id: `recipe-${Date.now()}`,
      domain: state.domain || 'unknown',
      name,
      selectorHint: cand?.selectorHint || '',
      nextSelector: state.nextSelector || '',
      transforms: [...state.transforms],
      hiddenColumns: Array.from(state.hiddenColumns),
      createdAt: Date.now(),
    };
    state.recipes.unshift(recipe);
    await api.storage.local.set({ [RECIPES_STORAGE_KEY]: state.recipes });
    el.recipeNameInput.value = '';
    renderRecipes();
    showToast(`Saved recipe "${name}".`);
  });

  el.btnExportRecipes.addEventListener('click', async () => {
    if (!requirePro('Saved Site Recipes')) return;
    await triggerDownload({
      filename: 'tableforge-recipes.json',
      mimeType: 'application/json;charset=utf-8',
      text: JSON.stringify(state.recipes, null, 2),
    });
    showToast('Exported site recipes JSON.');
  });

  el.inputImportRecipes.addEventListener('change', async (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target);
    if (!requirePro('Saved Site Recipes')) {
      input.value = '';
      return;
    }
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        throw new Error('Recipes JSON must be an array.');
      }
      const existingIds = new Set(state.recipes.map((r) => r.id));
      let added = 0;
      for (const item of parsed) {
        if (item && typeof item === 'object' && !existingIds.has(item.id)) {
          state.recipes.push({
            id: String(item.id || `recipe-${Date.now()}-${added}`),
            domain: String(item.domain || 'unknown'),
            name: String(item.name || 'Imported Recipe'),
            selectorHint: String(item.selectorHint || ''),
            nextSelector: String(item.nextSelector || ''),
            transforms: Array.isArray(item.transforms) ? item.transforms : [],
            hiddenColumns: Array.isArray(item.hiddenColumns) ? item.hiddenColumns : [],
            createdAt: Number(item.createdAt) || Date.now(),
          });
          added += 1;
        }
      }
      await api.storage.local.set({ [RECIPES_STORAGE_KEY]: state.recipes });
      renderRecipes();
      showToast(`Imported ${added} recipe(s).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid recipes JSON file.', true);
    } finally {
      input.value = '';
    }
  });

  // Live picker notifications while sidebar/panel is open
  if (api?.runtime?.onMessage) {
    api.runtime.onMessage.addListener((message) => {
      if (message?.type !== 'PICKER_RESULT') return;
      if (message.mode === 'extract') {
        if (message.payload?.ok && message.payload.candidate) {
          upsertPickedCandidate(message.payload.candidate);
          showToast('Extracted picked element.');
        } else if (message.payload?.error) {
          showToast(message.payload.error, true);
        }
      } else if (message.mode === 'nextButton' && message.selector) {
        state.nextSelector = message.selector;
        state.nextLabel = message.label || message.selector;
        el.nextSelectorDisplay.textContent = message.selector;
        showToast('Next button selector saved.');
      }
    });
  }
}

async function init() {
  const params = new URLSearchParams(location.search);
  state.mode = params.get('mode') === 'sidebar' ? 'sidebar' : 'popup';
  document.body.classList.add(`mode-${state.mode}`);
  if (state.mode === 'sidebar') {
    el.btnSidePanel.classList.add('hidden');
  }
  el.inlineBuyPro.href = CONFIG.CHECKOUT_URL;

  bindEvents();
  await loadPersistedState();
  await scanActivePage();
  await consumePendingPickerStorage();
}

init();
