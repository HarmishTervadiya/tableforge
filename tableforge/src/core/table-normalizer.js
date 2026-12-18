/**
 * Normalize raw cell text by collapsing non-breaking spaces and whitespace runs.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeCellText(raw) {
  if (raw === null || raw === undefined) {
    return '';
  }
  return String(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Expand HTML table cell descriptors (with colspan/rowspan) into a rectangular string matrix
 * and trim empty leading/trailing rows.
 * @param {Array<Array<{ text?: unknown, colspan?: number, rowspan?: number } | string>>} cellRows
 * @returns {string[][]}
 */
export function normalizeTableMatrix(cellRows) {
  if (!Array.isArray(cellRows) || cellRows.length === 0) {
    return [];
  }

  const grid = [];
  let maxCols = 0;

  for (let r = 0; r < cellRows.length; r++) {
    const srcRow = Array.isArray(cellRows[r]) ? cellRows[r] : [];
    if (!grid[r]) {
      grid[r] = [];
    }

    let c = 0;
    for (const rawCell of srcRow) {
      while (grid[r][c] !== undefined) {
        c += 1;
      }

      const isObj = rawCell !== null && typeof rawCell === 'object';
      const text = normalizeCellText(isObj ? rawCell.text : rawCell);
      const rawRowspan = isObj ? Number(rawCell.rowspan) : 1;
      const rawColspan = isObj ? Number(rawCell.colspan) : 1;
      const rowspan = Number.isFinite(rawRowspan) && rawRowspan >= 1 ? Math.floor(rawRowspan) : 1;
      const colspan = Number.isFinite(rawColspan) && rawColspan >= 1 ? Math.floor(rawColspan) : 1;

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
    return [];
  }

  const rectangular = grid.map((row) => {
    const out = new Array(maxCols);
    for (let c = 0; c < maxCols; c++) {
      out[c] = row?.[c] ?? '';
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

  return start > end ? [] : rectangular.slice(start, end + 1);
}

/**
 * Produce non-empty, unique column header names.
 * @param {unknown[]} rawHeaders
 * @returns {string[]}
 */
export function makeUniqueHeaders(rawHeaders) {
  const safe = Array.isArray(rawHeaders) ? rawHeaders : [];
  const used = new Set();

  return safe.map((raw, idx) => {
    const base = normalizeCellText(raw) || `Column ${idx + 1}`;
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
 * Split a normalized rectangular matrix into unique headers and body rows.
 * @param {string[][]} matrix
 * @param {boolean} [hasThead=false]
 * @returns {{ headers: string[], rows: string[][] }}
 */
export function extractHeaderAndRows(matrix, hasThead = false) {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { headers: [], rows: [] };
  }

  const maxCols = matrix.reduce(
    (max, r) => (Array.isArray(r) && r.length > max ? r.length : max),
    0
  );
  if (maxCols === 0) {
    return { headers: [], rows: [] };
  }

  const padded = matrix.map((row) => {
    const out = new Array(maxCols);
    for (let c = 0; c < maxCols; c++) {
      out[c] = normalizeCellText(row?.[c] ?? '');
    }
    return out;
  });

  if (hasThead) {
    return {
      headers: makeUniqueHeaders(padded[0]),
      rows: padded.slice(1),
    };
  }

  const generatedHeaders = Array.from({ length: maxCols }, (_, i) => `Column ${i + 1}`);
  return {
    headers: generatedHeaders,
    rows: padded,
  };
}

/**
 * Deduplicate newly harvested rows against existing rows for multi-page capture.
 * @param {unknown[][]} existingRows
 * @param {unknown[][]} newRows
 * @returns {{ rows: unknown[][], addedCount: number }}
 */
export function dedupeCapturedRows(existingRows, newRows) {
  const base = Array.isArray(existingRows) ? existingRows : [];
  const incoming = Array.isArray(newRows) ? newRows : [];

  const rowKey = (row) =>
    JSON.stringify((Array.isArray(row) ? row : []).map((c) => (c === null || c === undefined ? '' : String(c))));

  const seen = new Set();
  const combined = [];

  for (const row of base) {
    const key = rowKey(row);
    seen.add(key);
    combined.push(Array.isArray(row) ? [...row] : []);
  }

  let addedCount = 0;
  for (const row of incoming) {
    const key = rowKey(row);
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(Array.isArray(row) ? [...row] : []);
      addedCount += 1;
    }
  }

  return { rows: combined, addedCount };
}
