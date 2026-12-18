(() => {
  if (globalThis.__tableforgeLoaded) {
    return;
  }
  globalThis.__tableforgeLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const OVERLAY_ID = '__tableforge_highlight_overlay';
  const HUD_ID = '__tableforge_picker_hud';

  /** @type {Map<string, { id: string, kind: 'table' | 'list', el: Element, label: string, selectorHint: string, rowsCount: number, colsCount: number }>} */
  const refs = new Map();
  globalThis.__tableforgeRefs = refs;

  let activeHighlightTarget = null;
  let activeHighlightLabel = '';
  let highlightScrollBound = false;
  let pickerState = null;

  /**
   * Collapse whitespace and non-breaking spaces in cell text.
   * @param {unknown} raw
   * @returns {string}
   */
  function normalizeText(raw) {
    if (raw === null || raw === undefined) {
      return '';
    }
    return String(raw)
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Produce unique, non-empty column headers.
   * @param {unknown[]} rawHeaders
   * @returns {string[]}
   */
  function makeUniqueHeaders(rawHeaders) {
    const used = new Set();
    return (Array.isArray(rawHeaders) ? rawHeaders : []).map((raw, idx) => {
      const base = normalizeText(raw) || `Column ${idx + 1}`;
      let candidate = base;
      let counter = 2;
      while (used.has(candidate)) {
        candidate = `${base} (${counter})`;
        counter += 1;
      }
      used.add(candidate);
      return candidate;
    });
  }

  /**
   * Check whether a DOM element is currently visible on the page.
   * @param {Element | null} el
   * @returns {boolean}
   */
  function isVisible(el) {
    if (!el || el.nodeType !== 1) {
      return false;
    }
    if (el.closest('#' + OVERLAY_ID) || el.closest('#' + HUD_ID)) {
      return false;
    }
    const style = globalThis.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      parseFloat(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  }

  /**
   * Filter transient/state class names when building selectors or structural signatures.
   * @param {Element} el
   * @returns {string[]}
   */
  function getStableClasses(el) {
    const ignoreRe = /^(active|selected|hover|focus|focused|open|closed|visible|hidden|disabled|first|last|odd|even|is-|has-|js-)/i;
    return Array.from(el.classList || [])
      .filter((cls) => cls && !ignoreRe.test(cls) && !/^\d+$/.test(cls) && cls.length <= 48);
  }

  /**
   * Build a stable CSS selector for a given element.
   * @param {Element | null} el
   * @returns {string}
   */
  function buildSelector(el) {
    if (!el || el.nodeType !== 1) {
      return '';
    }

    if (el.id) {
      const escapedId = CSS.escape(el.id);
      try {
        if (document.querySelectorAll('#' + escapedId).length === 1) {
          return '#' + escapedId;
        }
      } catch {
        // Fall through to path builder
      }
    }

    const parts = [];
    let current = el;
    let depth = 0;

    while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement && depth < 6) {
      const tag = current.tagName.toLowerCase();

      if (current.id) {
        const escapedId = CSS.escape(current.id);
        try {
          if (document.querySelectorAll('#' + escapedId).length === 1) {
            parts.unshift('#' + escapedId);
            break;
          }
        } catch {
          // Ignore invalid selector edge cases
        }
      }

      let part = tag;
      const stableClasses = getStableClasses(current).slice(0, 2);
      if (stableClasses.length > 0) {
        part += '.' + stableClasses.map((c) => CSS.escape(c)).join('.');
      }

      const parent = current.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter(
          (sib) => sib.tagName === current.tagName
        );
        if (sameTagSiblings.length > 1) {
          const idx = sameTagSiblings.indexOf(current) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }

      parts.unshift(part);
      const candidate = parts.join(' > ');
      try {
        const matches = document.querySelectorAll(candidate);
        if (matches.length === 1 && matches[0] === el) {
          return candidate;
        }
      } catch {
        // Continue climbing
      }

      current = parent;
      depth += 1;
    }

    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  /**
   * Compute a normalized rectangular matrix directly from a <table> element,
   * respecting colspan and rowspan while ignoring nested tables.
   * @param {HTMLTableElement} tableEl
   * @returns {{ headers: string[], rows: string[][] } | null}
   */
  function extractTable(tableEl) {
    if (!tableEl || !isVisible(tableEl)) {
      return null;
    }

    const rawRows = Array.from(tableEl.querySelectorAll('tr')).filter(
      (tr) => tr.closest('table') === tableEl && isVisible(tr)
    );
    if (rawRows.length === 0) {
      return null;
    }

    const grid = [];
    let maxCols = 0;
    let firstRowThCount = 0;
    let firstRowCellCount = 0;
    const hasExplicitThead = Boolean(tableEl.tHead && tableEl.tHead.rows.length > 0);

    for (let r = 0; r < rawRows.length; r++) {
      const tr = rawRows[r];
      const cells = Array.from(tr.children).filter(
        (cell) =>
          (cell.tagName === 'TH' || cell.tagName === 'TD') &&
          cell.closest('tr') === tr
      );

      if (r === 0) {
        firstRowCellCount = cells.length;
        firstRowThCount = cells.filter((c) => c.tagName === 'TH').length;
      }

      if (!grid[r]) {
        grid[r] = [];
      }

      let c = 0;
      for (const cell of cells) {
        while (grid[r][c] !== undefined) {
          c += 1;
        }

        const text = normalizeText(cell.innerText ?? cell.textContent ?? '');
        const rawRowspan = parseInt(cell.getAttribute('rowspan') || '1', 10);
        const rawColspan = parseInt(cell.getAttribute('colspan') || '1', 10);
        const rowspan = Number.isFinite(rawRowspan) && rawRowspan >= 1 ? Math.min(rawRowspan, 200) : 1;
        const colspan = Number.isFinite(rawColspan) && rawColspan >= 1 ? Math.min(rawColspan, 100) : 1;

        for (let dr = 0; dr < rowspan; dr++) {
          const targetRow = r + dr;
          if (!grid[targetRow]) {
            grid[targetRow] = [];
          }
          for (let dc = 0; dc < colspan; dc++) {
            const targetCol = c + dc;
            if (grid[targetRow][targetCol] === undefined) {
              grid[targetRow][targetCol] = text;
            }
          }
        }

        c += colspan;
        if (c > maxCols) {
          maxCols = c;
        }
      }

      if (grid[r].length > maxCols) {
        maxCols = grid[r].length;
      }
    }

    if (maxCols === 0) {
      return null;
    }

    const rectangular = grid.map((row) => {
      const out = new Array(maxCols);
      for (let i = 0; i < maxCols; i++) {
        out[i] = normalizeText(row?.[i] ?? '');
      }
      return out;
    });

    const isRowEmpty = (row) => row.every((cell) => cell === '');
    let start = 0;
    while (start < rectangular.length && isRowEmpty(rectangular[start])) {
      start += 1;
    }
    let end = rectangular.length - 1;
    while (end >= start && isRowEmpty(rectangular[end])) {
      end -= 1;
    }
    if (start > end) {
      return null;
    }

    const trimmed = rectangular.slice(start, end + 1);
    if (trimmed.length === 1 && maxCols <= 1) {
      // Ignore single-cell 1x1 layout tables
      return null;
    }

    const firstRowIsHeader =
      hasExplicitThead ||
      (firstRowCellCount > 0 &&
        firstRowThCount > 0 &&
        (firstRowThCount === firstRowCellCount || (trimmed.length > 1 && firstRowThCount >= Math.ceil(firstRowCellCount / 2))));

    if (firstRowIsHeader && trimmed.length >= 1) {
      return {
        headers: makeUniqueHeaders(trimmed[0]),
        rows: trimmed.slice(1),
      };
    }

    return {
      headers: Array.from({ length: maxCols }, (_, i) => `Column ${i + 1}`),
      rows: trimmed,
    };
  }

  /**
   * Infer a clean header label from an element's tag, attributes, or class name.
   * @param {Element} el
   * @param {number} fallbackIndex
   * @returns {string}
   */
  function inferFieldHeader(el, fallbackIndex) {
    const testId = el.getAttribute('data-testid') || el.getAttribute('itemprop');
    if (testId) {
      return normalizeText(testId.replace(/[-_]+/g, ' '));
    }

    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      return 'Title';
    }
    if (tag === 'time') {
      return 'Date';
    }
    if (tag === 'a') {
      return 'Link Text';
    }

    const cls = Array.from(el.classList || []).find((c) => c.length >= 3 && c.length <= 28);
    if (cls) {
      const cleaned = cls
        .replace(/[-_]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .trim();
      if (cleaned) {
        return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
      }
    }

    return `Field ${fallbackIndex}`;
  }

  /**
   * Extract ordered leaf fields and optional primary link URL from a repeating card/item element.
   * @param {Element} itemEl
   * @returns {{ fields: Array<{ key: string, label: string, value: string }>, primaryHref: string }}
   */
  function extractItemFields(itemEl) {
    const fields = [];
    const seenTexts = new Set();
    let primaryHref = '';

    const anchor = itemEl.tagName === 'A' ? itemEl : itemEl.querySelector('a[href]');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
        try {
          primaryHref = new URL(href, location.href).href;
        } catch {
          primaryHref = href;
        }
      }
    }

    const walker = document.createTreeWalker(itemEl, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        const el = /** @type {Element} */ (node);
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SVG') {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    let slot = 1;
    while ((node = walker.nextNode())) {
      const el = /** @type {Element} */ (node);
      if (!isVisible(el)) {
        continue;
      }

      const hasElementChildren = el.children.length > 0;
      const isHeadingOrLink = /^H[1-6]$/.test(el.tagName) || el.tagName === 'A' || el.tagName === 'TIME';
      if (hasElementChildren && !isHeadingOrLink) {
        continue;
      }

      const text = normalizeText(el.innerText ?? el.textContent ?? '');
      if (!text || seenTexts.has(text)) {
        continue;
      }

      // Skip if a child element will capture the exact same text
      if (
        hasElementChildren &&
        Array.from(el.children).some((ch) => normalizeText(ch.textContent) === text)
      ) {
        continue;
      }

      seenTexts.add(text);
      const clsKey = getStableClasses(el).slice(0, 2).join('.');
      const key = `${el.tagName.toLowerCase()}${clsKey ? '.' + clsKey : ''}#${slot}`;
      fields.push({
        key,
        label: inferFieldHeader(el, slot),
        value: text,
      });
      slot += 1;

      if (fields.length >= 16) {
        break;
      }
    }

    // Fallback when item itself is a flat leaf element
    if (fields.length === 0) {
      const text = normalizeText(itemEl.innerText ?? itemEl.textContent ?? '');
      if (text) {
        fields.push({ key: 'text#1', label: 'Item', value: text });
      }
    }

    return { fields, primaryHref };
  }

  /**
   * Compute structural signature for grouping repeating sibling elements.
   * @param {Element} el
   * @returns {string}
   */
  function getChildSignature(el) {
    const tag = el.tagName.toLowerCase();
    const classes = getStableClasses(el).slice(0, 3).sort().join('.');
    return `${tag}:${classes}`;
  }

  /**
   * Convert a group of >= minItems repeating sibling elements into tabular { headers, rows }.
   * @param {Element[]} items
   * @returns {{ headers: string[], rows: string[][] } | null}
   */
  function convertItemsToTable(items) {
    if (!Array.isArray(items) || items.length < 2) {
      return null;
    }

    const extracted = items.map((el) => extractItemFields(el));
    const orderedKeys = [];
    const keyLabels = new Map();

    for (const item of extracted) {
      for (const field of item.fields) {
        if (!keyLabels.has(field.key)) {
          keyLabels.set(field.key, field.label);
          orderedKeys.push(field.key);
        }
      }
    }

    if (orderedKeys.length === 0) {
      return null;
    }

    const hasLinks = extracted.some((item) => Boolean(item.primaryHref));
    const rawHeaders = orderedKeys.map((k) => keyLabels.get(k) || 'Field');
    if (hasLinks) {
      rawHeaders.push('URL');
    }

    const headers = makeUniqueHeaders(rawHeaders);
    const rows = extracted.map((item) => {
      const byKey = new Map(item.fields.map((f) => [f.key, f.value]));
      const row = orderedKeys.map((k) => byKey.get(k) ?? '');
      if (hasLinks) {
        row.push(item.primaryHref || '');
      }
      return row;
    });

    // Require meaningful tabular structure (either >= 2 columns or >= 3 non-trivial items)
    const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.length > 0));
    if (nonEmptyRows.length < items.length) {
      return null;
    }

    const priceOrStructuredSignal = extracted.some(
      (item) => item.fields.length >= 2 || item.fields.some((f) => /[$€£¥₹]\s?\d/.test(f.value))
    );
    if (headers.length < 2 && !priceOrStructuredSignal) {
      return null;
    }

    return { headers, rows: nonEmptyRows };
  }

  /**
   * Detect repeating sibling DOM groups across the page.
   * @param {Set<Element>} excludedContainers
   * @returns {Array<{ el: Element, headers: string[], rows: string[][], label: string, selectorHint: string }>}
   */
  function detectRepeatingLists(excludedContainers) {
    const containers = document.querySelectorAll(
      'div, ul, ol, section, article, [role="grid"], [role="list"]'
    );
    const results = [];
    const seenContainers = new Set();

    for (const container of containers) {
      if (seenContainers.has(container) || excludedContainers.has(container)) {
        continue;
      }
      if (container.closest('table, nav, [role="navigation"], #' + OVERLAY_ID + ', #' + HUD_ID)) {
        continue;
      }
      if (!isVisible(container)) {
        continue;
      }

      const visibleChildren = Array.from(container.children).filter(isVisible);
      if (visibleChildren.length < 3) {
        continue;
      }

      // Group children by tag+class structural signature
      const groups = new Map();
      for (const child of visibleChildren) {
        const sig = getChildSignature(child);
        if (!groups.has(sig)) {
          groups.set(sig, []);
        }
        groups.get(sig).push(child);
      }

      let bestGroup = null;
      for (const group of groups.values()) {
        if (group.length >= 3 && (!bestGroup || group.length > bestGroup.length)) {
          bestGroup = group;
        }
      }

      if (!bestGroup) {
        continue;
      }

      // Require structured child fields / links / prices (avoid trivial single-word chips)
      const converted = convertItemsToTable(bestGroup);
      if (!converted || converted.rows.length < 3 || converted.headers.length < 2) {
        continue;
      }

      // Avoid nested duplicate container if an ancestor/descendant already captured same count
      const alreadyWrapped = results.some(
        (existing) => existing.el.contains(container) || container.contains(existing.el)
      );
      if (alreadyWrapped) {
        continue;
      }

      seenContainers.add(container);
      const selectorHint = buildSelector(container);
      const ariaLabel = normalizeText(container.getAttribute('aria-label'));
      const heading = container.closest('section, article')?.querySelector('h1, h2, h3');
      const label = ariaLabel || normalizeText(heading?.textContent).slice(0, 32) || selectorHint;

      results.push({
        el: container,
        headers: converted.headers,
        rows: converted.rows,
        label,
        selectorHint,
      });

      if (results.length >= 25) {
        break;
      }
    }

    return results;
  }

  /**
   * Scan the current document for all extractable tables and repeating lists.
   * @returns {Array<Record<string, any>>}
   */
  function scanPage() {
    refs.clear();
    const candidates = [];
    const tableEls = Array.from(document.querySelectorAll('table'));
    const excludedForLists = new Set();

    let tableNum = 1;
    for (const tableEl of tableEls) {
      const parsed = extractTable(tableEl);
      if (!parsed) {
        continue;
      }

      const id = `table-${tableNum}`;
      const selectorHint = buildSelector(tableEl);
      const caption = normalizeText(tableEl.caption?.textContent || tableEl.getAttribute('aria-label'));
      const label = caption || `Table #${tableNum}`;
      const candidate = {
        id,
        kind: 'table',
        label,
        rowsCount: parsed.rows.length,
        colsCount: parsed.headers.length,
        headers: parsed.headers,
        rows: parsed.rows,
        selectorHint,
      };

      refs.set(id, {
        id,
        kind: 'table',
        el: tableEl,
        label,
        selectorHint,
        rowsCount: candidate.rowsCount,
        colsCount: candidate.colsCount,
      });
      excludedForLists.add(tableEl);
      candidates.push(candidate);
      tableNum += 1;
    }

    const lists = detectRepeatingLists(excludedForLists);
    let listNum = 1;
    for (const list of lists) {
      const id = `list-${listNum}`;
      const label = list.label && list.label !== list.selectorHint ? list.label : `List #${listNum}`;
      const candidate = {
        id,
        kind: 'list',
        label,
        rowsCount: list.rows.length,
        colsCount: list.headers.length,
        headers: list.headers,
        rows: list.rows,
        selectorHint: list.selectorHint,
      };

      refs.set(id, {
        id,
        kind: 'list',
        el: list.el,
        label,
        selectorHint: list.selectorHint,
        rowsCount: candidate.rowsCount,
        colsCount: candidate.colsCount,
      });
      candidates.push(candidate);
      listNum += 1;
    }

    return candidates;
  }

  /**
   * Ensure the fixed highlight overlay DOM exists (built strictly via createElement/textContent).
   * @returns {{ box: HTMLDivElement, badge: HTMLDivElement }}
   */
  function getOrCreateOverlay() {
    let box = document.getElementById(OVERLAY_ID);
    if (box) {
      const badge = box.firstElementChild;
      return { box: /** @type {HTMLDivElement} */ (box), badge: /** @type {HTMLDivElement} */ (badge) };
    }

    box = document.createElement('div');
    box.id = OVERLAY_ID;
    Object.assign(box.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483647',
      border: '2px solid #0f766e',
      backgroundColor: 'rgba(15, 118, 110, 0.10)',
      borderRadius: '6px',
      boxShadow: '0 0 0 2px rgba(255,255,255,0.65)',
      transition: 'all 120ms ease-out',
      display: 'none',
    });

    const badge = document.createElement('div');
    Object.assign(badge.style, {
      position: 'absolute',
      top: '-26px',
      left: '0',
      padding: '3px 8px',
      borderRadius: '999px',
      backgroundColor: '#0f172a',
      color: '#f8fafc',
      fontSize: '11px',
      fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      boxShadow: '0 2px 8px rgba(15, 23, 42, 0.25)',
    });
    box.appendChild(badge);
    (document.body || document.documentElement).appendChild(box);
    return { box, badge };
  }

  /**
   * Reposition the active highlight overlay over activeHighlightTarget.
   */
  function updateHighlightPosition() {
    const box = document.getElementById(OVERLAY_ID);
    if (!box || !activeHighlightTarget || !document.contains(activeHighlightTarget)) {
      return;
    }
    const rect = activeHighlightTarget.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.top = `${Math.max(0, rect.top)}px`;
    box.style.left = `${Math.max(0, rect.left)}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;

    const badge = /** @type {HTMLDivElement | null} */ (box.firstElementChild);
    if (badge) {
      badge.textContent = activeHighlightLabel;
      badge.style.top = rect.top < 30 ? '4px' : '-26px';
    }
  }

  /**
   * Highlight an element with a floating TableForge pill badge.
   * @param {Element} el
   * @param {string} labelText
   * @param {boolean} scrollIntoView
   */
  function highlightElement(el, labelText, scrollIntoView = true) {
    if (!el || !document.contains(el)) {
      return;
    }
    activeHighlightTarget = el;
    activeHighlightLabel = labelText;
    getOrCreateOverlay();

    if (scrollIntoView) {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      } catch {
        el.scrollIntoView();
      }
    }

    updateHighlightPosition();

    if (!highlightScrollBound) {
      highlightScrollBound = true;
      window.addEventListener('scroll', updateHighlightPosition, true);
      window.addEventListener('resize', updateHighlightPosition, true);
    }
  }

  /**
   * Clear any active highlight overlay.
   */
  function clearHighlight() {
    activeHighlightTarget = null;
    activeHighlightLabel = '';
    const box = document.getElementById(OVERLAY_ID);
    if (box) {
      box.style.display = 'none';
    }
  }

  /**
   * Resolve the nearest extractable table or repeating container from a picked DOM element.
   * @param {Element} clickedEl
   * @returns {{ kind: 'table' | 'list', el: Element, headers: string[], rows: string[][], label: string, selectorHint: string } | null}
   */
  function resolvePickedExtractTarget(clickedEl) {
    const nearestTable = clickedEl.closest('table');
    if (nearestTable) {
      const parsed = extractTable(nearestTable);
      if (parsed) {
        return {
          kind: 'table',
          el: nearestTable,
          headers: parsed.headers,
          rows: parsed.rows,
          label: normalizeText(nearestTable.caption?.textContent) || 'Picked Table',
          selectorHint: buildSelector(nearestTable),
        };
      }
    }

    // Climb ancestors looking for a repeating sibling container (>= 2 similar items)
    let current = clickedEl;
    let depth = 0;
    while (current && current !== document.body && current !== document.documentElement && depth < 10) {
      const parent = current.parentElement;
      if (parent && parent !== document.body) {
        const visibleSiblings = Array.from(parent.children).filter(isVisible);
        const sig = getChildSignature(current);
        const matching = visibleSiblings.filter((sib) => getChildSignature(sib) === sig);
        if (matching.length >= 2) {
          const converted = convertItemsToTable(matching);
          if (converted) {
            return {
              kind: 'list',
              el: parent,
              headers: converted.headers,
              rows: converted.rows,
              label: 'Picked List',
              selectorHint: buildSelector(parent),
            };
          }
        }
      }
      current = parent;
      depth += 1;
    }

    // Direct fallback if element itself contains repeating items
    const children = Array.from(clickedEl.children).filter(isVisible);
    if (children.length >= 2) {
      const converted = convertItemsToTable(children);
      if (converted) {
        return {
          kind: 'list',
          el: clickedEl,
          headers: converted.headers,
          rows: converted.rows,
          label: 'Picked List',
          selectorHint: buildSelector(clickedEl),
        };
      }
    }

    return null;
  }

  /**
   * Persist picker payload to extension local storage and notify runtime.
   * @param {Record<string, any>} message
   */
  async function persistAndNotifyPicker(message) {
    try {
      const store = api.storage?.local;
      if (store) {
        if (message.mode === 'extract') {
          await store.set({ tf_picker_result: message.payload });
        } else if (message.mode === 'nextButton') {
          await store.set({
            tf_next_button_result: {
              selector: message.selector,
              label: message.label,
              updatedAt: Date.now(),
            },
          });
        }
      }
    } catch {
      // Storage quota or unavailable; runtime message still sent
    }

    try {
      await api.runtime.sendMessage({
        type: 'PICKER_RESULT',
        ...message,
      });
    } catch {
      // Panel may be closed (popup closed while picking); stored value will be read on reopen
    }
  }

  /**
   * Clean up the interactive element picker HUD and listeners.
   */
  function stopPicker() {
    if (!pickerState) {
      return;
    }
    document.removeEventListener('mousemove', pickerState.onMove, true);
    document.removeEventListener('click', pickerState.onClick, true);
    document.removeEventListener('keydown', pickerState.onKeyDown, true);
    if (pickerState.hud && pickerState.hud.parentNode) {
      pickerState.hud.parentNode.removeChild(pickerState.hud);
    }
    pickerState = null;
    clearHighlight();
  }

  /**
   * Start interactive click-to-pick mode on the active page.
   * @param {'extract' | 'nextButton'} mode
   */
  function startPicker(mode) {
    stopPicker();

    const hud = document.createElement('div');
    hud.id = HUD_ID;
    Object.assign(hud.style, {
      position: 'fixed',
      top: '12px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      backgroundColor: '#0f172a',
      color: '#f8fafc',
      padding: '8px 14px',
      borderRadius: '999px',
      fontSize: '12px',
      fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif',
      fontWeight: '600',
      boxShadow: '0 8px 24px rgba(15, 23, 42, 0.35)',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      pointerEvents: 'auto',
    });

    const msgSpan = document.createElement('span');
    msgSpan.textContent =
      mode === 'nextButton'
        ? 'TableForge: Click the "Next" pagination button on the page • Esc to cancel'
        : 'TableForge: Click any table or repeating list item to extract • Esc to cancel';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    Object.assign(cancelBtn.style, {
      backgroundColor: '#334155',
      color: '#f8fafc',
      border: 'none',
      borderRadius: '999px',
      padding: '3px 10px',
      fontSize: '11px',
      cursor: 'pointer',
    });
    cancelBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      stopPicker();
    });

    hud.appendChild(msgSpan);
    hud.appendChild(cancelBtn);
    (document.body || document.documentElement).appendChild(hud);

    const onMove = (e) => {
      const target = /** @type {Element | null} */ (e.target);
      if (!target || target.closest('#' + HUD_ID) || target.closest('#' + OVERLAY_ID)) {
        return;
      }
      if (mode === 'extract') {
        const table = target.closest('table');
        const previewEl = table || target;
        highlightElement(previewEl, 'TableForge • Click to select', false);
      } else {
        const btn = target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') || target;
        highlightElement(btn, 'TableForge • Next Button', false);
      }
    };

    const onClick = (e) => {
      const target = /** @type {Element | null} */ (e.target);
      if (!target || target.closest('#' + HUD_ID)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (mode === 'nextButton') {
        const clickable =
          target.closest('a, button, [role="button"], input[type="button"], input[type="submit"]') ||
          target;
        const selector = buildSelector(clickable);
        const label = normalizeText(clickable.textContent || clickable.getAttribute('aria-label')).slice(0, 40) || selector;
        stopPicker();
        persistAndNotifyPicker({
          mode: 'nextButton',
          selector,
          label,
        });
        return;
      }

      const resolved = resolvePickedExtractTarget(target);
      stopPicker();
      if (!resolved) {
        persistAndNotifyPicker({
          mode: 'extract',
          payload: {
            ok: false,
            error: 'No table or repeating list found at the clicked element.',
          },
        });
        return;
      }

      const id = `picked-${Date.now()}`;
      const candidate = {
        id,
        kind: resolved.kind,
        label: resolved.label,
        rowsCount: resolved.rows.length,
        colsCount: resolved.headers.length,
        headers: resolved.headers,
        rows: resolved.rows,
        selectorHint: resolved.selectorHint,
      };
      refs.set(id, {
        id,
        kind: resolved.kind,
        el: resolved.el,
        label: resolved.label,
        selectorHint: resolved.selectorHint,
        rowsCount: candidate.rowsCount,
        colsCount: candidate.colsCount,
      });

      persistAndNotifyPicker({
        mode: 'extract',
        payload: {
          ok: true,
          candidate,
        },
      });
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopPicker();
      }
    };

    pickerState = { mode, hud, onMove, onClick, onKeyDown };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  /**
   * Build a compact content signature for a candidate's rows to detect pagination changes.
   * @param {string[][]} rows
   * @returns {string}
   */
  function computeRowsSignature(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return 'empty';
    }
    const sample = [rows[0], rows[Math.floor(rows.length / 2)], rows[rows.length - 1]];
    return `${rows.length}:${JSON.stringify(sample)}`;
  }

  /**
   * Re-extract a matching table or list by selectorHint or candidate ID.
   * @param {{ targetSelector?: string, targetId?: string, targetKind?: string }} opts
   * @returns {Record<string, any> | null}
   */
  function reextractTarget({ targetSelector, targetId, targetKind } = {}) {
    if (targetSelector) {
      try {
        const el = document.querySelector(targetSelector);
        if (el) {
          if (el.tagName === 'TABLE' || targetKind === 'table') {
            const tableEl = el.tagName === 'TABLE' ? el : el.querySelector('table');
            if (tableEl) {
              const parsed = extractTable(/** @type {HTMLTableElement} */ (tableEl));
              if (parsed) {
                return {
                  id: targetId || 'harvest-table',
                  kind: 'table',
                  label: normalizeText(tableEl.caption?.textContent) || 'Harvested Table',
                  rowsCount: parsed.rows.length,
                  colsCount: parsed.headers.length,
                  headers: parsed.headers,
                  rows: parsed.rows,
                  selectorHint: targetSelector,
                };
              }
            }
          }
          const visibleChildren = Array.from(el.children).filter(isVisible);
          if (visibleChildren.length >= 2) {
            const groups = new Map();
            for (const child of visibleChildren) {
              const sig = getChildSignature(child);
              if (!groups.has(sig)) groups.set(sig, []);
              groups.get(sig).push(child);
            }
            let bestGroup = null;
            for (const g of groups.values()) {
              if (!bestGroup || g.length > bestGroup.length) bestGroup = g;
            }
            if (bestGroup) {
              const converted = convertItemsToTable(bestGroup);
              if (converted) {
                return {
                  id: targetId || 'harvest-list',
                  kind: 'list',
                  label: 'Harvested List',
                  rowsCount: converted.rows.length,
                  colsCount: converted.headers.length,
                  headers: converted.headers,
                  rows: converted.rows,
                  selectorHint: targetSelector,
                };
              }
            }
          }
        }
      } catch {
        // Fallback to rescan
      }
    }

    const scanned = scanPage();
    if (targetId) {
      const exact = scanned.find((c) => c.id === targetId);
      if (exact) return exact;
    }
    if (targetKind) {
      const sameKind = scanned.find((c) => c.kind === targetKind);
      if (sameKind) return sameKind;
    }
    return scanned[0] ?? null;
  }

  /**
   * Click the pagination Next button, observe DOM changes, and return the newly extracted page data.
   * @param {{ selector: string, targetSelector?: string, targetId?: string, targetKind?: string, prevSignature?: string, timeoutMs?: number }} msg
   * @returns {Promise<Record<string, any>>}
   */
  async function clickNextAndWait(msg) {
    const selector = String(msg?.selector ?? '').trim();
    if (!selector) {
      return { ok: false, done: true, error: 'Missing Next button selector.' };
    }

    let btn = null;
    try {
      btn = document.querySelector(selector);
    } catch (err) {
      return {
        ok: false,
        done: true,
        error: err instanceof Error ? err.message : 'Invalid Next button selector.',
      };
    }

    if (!btn || !isVisible(btn)) {
      return { ok: false, done: true, error: 'Next button is no longer visible.' };
    }

    const isDisabled =
      btn.hasAttribute('disabled') ||
      btn.getAttribute('aria-disabled') === 'true' ||
      btn.classList.contains('disabled');
    if (isDisabled) {
      return { ok: false, done: true, error: 'Next button is disabled (reached last page).' };
    }

    const prevSignature =
      msg.prevSignature ||
      computeRowsSignature(
        reextractTarget({
          targetSelector: msg.targetSelector,
          targetId: msg.targetId,
          targetKind: msg.targetKind,
        })?.rows ?? []
      );

    const timeoutMs = Number.isFinite(Number(msg.timeoutMs)) ? Math.max(1000, Number(msg.timeoutMs)) : 8000;

    btn.click();

    return new Promise((resolve) => {
      let settled = false;
      let observer = null;
      let pollId = null;
      let timeoutId = null;
      let settleTimer = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (observer) observer.disconnect();
        if (pollId) clearInterval(pollId);
        if (timeoutId) clearTimeout(timeoutId);
        if (settleTimer) clearTimeout(settleTimer);
        resolve(result);
      };

      const checkChange = () => {
        const candidate = reextractTarget({
          targetSelector: msg.targetSelector,
          targetId: msg.targetId,
          targetKind: msg.targetKind,
        });
        if (!candidate) {
          return;
        }
        const sig = computeRowsSignature(candidate.rows);
        if (sig !== prevSignature && sig !== 'empty') {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            const finalCandidate = reextractTarget({
              targetSelector: msg.targetSelector,
              targetId: msg.targetId,
              targetKind: msg.targetKind,
            });
            const finalSig = computeRowsSignature(finalCandidate?.rows ?? []);
            finish({
              ok: true,
              candidate: finalCandidate || candidate,
              signature: finalSig,
            });
          }, 150);
        }
      };

      observer = new MutationObserver(() => {
        checkChange();
      });
      if (document.body) {
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }

      pollId = setInterval(checkChange, 200);
      timeoutId = setTimeout(() => {
        finish({
          ok: false,
          done: true,
          error: 'Timed out waiting for next page rows to update.',
        });
      }, timeoutMs);
    });
  }

  /**
   * Handle messages from the extension panel or background script.
   */
  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') {
      sendResponse({ ok: false, error: 'Invalid message' });
      return false;
    }

    switch (message.type) {
      case 'PING':
        sendResponse({ ok: true });
        return false;

      case 'SCAN_PAGE': {
        const candidates = scanPage();
        sendResponse({ ok: true, candidates, url: location.href, domain: location.hostname });
        return false;
      }

      case 'HIGHLIGHT': {
        const ref = refs.get(message.id);
        if (!ref) {
          sendResponse({ ok: false, error: 'Target reference not found.' });
          return false;
        }
        highlightElement(ref.el, `TableForge • ${ref.rowsCount}×${ref.colsCount}`, message.scroll !== false);
        sendResponse({ ok: true });
        return false;
      }

      case 'CLEAR_HIGHLIGHT':
        clearHighlight();
        sendResponse({ ok: true });
        return false;

      case 'SCRAPE_BY_INDEX': {
        const ref = refs.get(message.id);
        if (!ref) {
          sendResponse({ ok: false, error: 'Target reference not found.' });
          return false;
        }
        const candidate = reextractTarget({
          targetSelector: ref.selectorHint,
          targetId: ref.id,
          targetKind: ref.kind,
        });
        sendResponse(candidate ? { ok: true, candidate } : { ok: false, error: 'Failed to re-extract target.' });
        return false;
      }

      case 'START_PICKER':
        startPicker(message.mode === 'nextButton' ? 'nextButton' : 'extract');
        sendResponse({ ok: true });
        return false;

      case 'STOP_PICKER':
        stopPicker();
        sendResponse({ ok: true });
        return false;

      case 'CLICK_NEXT':
        clickNextAndWait(message)
          .then(sendResponse)
          .catch((err) =>
            sendResponse({
              ok: false,
              done: true,
              error: err instanceof Error ? err.message : 'Pagination click failed.',
            })
          );
        return true;

      case 'REEXTRACT_TARGET': {
        const candidate = reextractTarget(message);
        if (!candidate) {
          sendResponse({ ok: false, error: 'Target not found on new page.' });
          return false;
        }
        sendResponse({
          ok: true,
          candidate,
          signature: computeRowsSignature(candidate.rows),
        });
        return false;
      }

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${String(message.type)}` });
        return false;
    }
  });
})();
