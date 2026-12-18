const CURRENCY_CODES_RE = /^(?:USD|EUR|GBP|INR|JPY|CNY|CAD|AUD|CHF|SGD|HKD|KRW|BRL|MXN|RUB|TRY)\s+/i;
const CURRENCY_SYMBOLS_RE = /[$€£¥₹₩₽₺฿₫₱₪₴₦₵₡₲₸₼₾]/g;
const CLEAN_NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

/**
 * Strip currency symbols, thousands separators, and accounting parentheses if monetary.
 * Leaves non-monetary strings intact.
 * @param {unknown} value
 * @returns {unknown}
 */
function stripCurrencyValue(value) {
  if (typeof value !== 'string') {
    return value;
  }
  let s = value.trim();
  if (!s) {
    return value;
  }

  let isNegative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    isNegative = true;
    s = s.slice(1, -1).trim();
  }

  if (s.startsWith('-')) {
    isNegative = !isNegative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }

  const hadCurrencyMarker = CURRENCY_CODES_RE.test(s) || CURRENCY_SYMBOLS_RE.test(s);
  CURRENCY_SYMBOLS_RE.lastIndex = 0;

  if (!hadCurrencyMarker) {
    return value;
  }

  s = s.replace(CURRENCY_CODES_RE, '').replace(CURRENCY_SYMBOLS_RE, '').trim();

  if (s.startsWith('-')) {
    isNegative = !isNegative;
    s = s.slice(1).trim();
  }

  // Remove standard comma thousands separators (e.g. 1,299.50 or 1,00,000)
  const normalized = s.replace(/,/g, '');
  if (!CLEAN_NUMERIC_RE.test(normalized)) {
    return value;
  }

  return isNegative ? `-${normalized}` : normalized;
}

/**
 * Apply a single non-mutating transform step to { headers, rows }.
 * @param {string[]} headers
 * @param {unknown[][]} rows
 * @param {Record<string, any>} transform
 * @param {number} stepIndex
 * @param {Array<{ index: number, type: string, message: string }>} errors
 * @returns {{ headers: string[], rows: unknown[][] }}
 */
function applySingleTransform(headers, rows, transform, stepIndex, errors) {
  if (!transform || typeof transform !== 'object') {
    return { headers, rows };
  }

  const colIdx = transform.columnIndex;

  switch (transform.type) {
    case 'trim': {
      const hasCol = Number.isInteger(colIdx) && colIdx >= 0 && colIdx < headers.length;
      const nextHeaders = hasCol
        ? headers.map((h, i) => (i === colIdx && typeof h === 'string' ? h.trim() : h))
        : headers.map((h) => (typeof h === 'string' ? h.trim() : h));
      const nextRows = rows.map((row) =>
        row.map((cell, i) => {
          if (hasCol && i !== colIdx) {
            return cell;
          }
          return typeof cell === 'string' ? cell.trim() : cell;
        })
      );
      return { headers: nextHeaders, rows: nextRows };
    }

    case 'stripCurrency': {
      if (!Number.isInteger(colIdx) || colIdx < 0 || colIdx >= headers.length) {
        return { headers, rows };
      }
      const nextRows = rows.map((row) =>
        row.map((cell, i) => (i === colIdx ? stripCurrencyValue(cell) : cell))
      );
      return { headers, rows: nextRows };
    }

    case 'regexReplace': {
      if (!Number.isInteger(colIdx) || colIdx < 0 || colIdx >= headers.length) {
        return { headers, rows };
      }
      let regex;
      try {
        regex = new RegExp(String(transform.pattern ?? ''), String(transform.flags ?? 'g'));
      } catch (err) {
        errors.push({
          index: stepIndex,
          type: 'regexReplace',
          message: err instanceof Error ? err.message : 'Invalid regular expression',
        });
        return { headers, rows };
      }

      const replacement = String(transform.replacement ?? '');
      const nextRows = rows.map((row) =>
        row.map((cell, i) => {
          if (i !== colIdx) {
            return cell;
          }
          const str = cell === null || cell === undefined ? '' : String(cell);
          return str.replace(regex, replacement);
        })
      );
      return { headers, rows: nextRows };
    }

    case 'splitColumn': {
      if (!Number.isInteger(colIdx) || colIdx < 0 || colIdx >= headers.length) {
        return { headers, rows };
      }
      const delimiter = String(transform.delimiter ?? '');
      const origHeader = String(headers[colIdx] ?? `Column ${colIdx + 1}`);
      const leftName = String(transform.leftName ?? '').trim() || `${origHeader}_1`;
      const rightName = String(transform.rightName ?? '').trim() || `${origHeader}_2`;

      const nextHeaders = [
        ...headers.slice(0, colIdx),
        leftName,
        rightName,
        ...headers.slice(colIdx + 1),
      ];

      const nextRows = rows.map((row) => {
        const raw = row[colIdx] === null || row[colIdx] === undefined ? '' : String(row[colIdx]);
        let left = raw;
        let right = '';
        if (delimiter.length > 0) {
          const splitAt = raw.indexOf(delimiter);
          if (splitAt !== -1) {
            left = raw.slice(0, splitAt);
            right = raw.slice(splitAt + delimiter.length);
          }
        }
        return [...row.slice(0, colIdx), left, right, ...row.slice(colIdx + 1)];
      });

      return { headers: nextHeaders, rows: nextRows };
    }

    case 'dedupeRows': {
      const keyColIdx = transform.keyColumnIndex;
      const hasKeyCol =
        keyColIdx !== null &&
        keyColIdx !== undefined &&
        Number.isInteger(keyColIdx) &&
        keyColIdx >= 0 &&
        keyColIdx < headers.length;
      const seen = new Set();
      const nextRows = [];
      for (const row of rows) {
        const key = hasKeyCol
          ? String(row[keyColIdx] ?? '')
          : JSON.stringify(row.map((c) => (c === null || c === undefined ? '' : String(c))));
        if (!seen.has(key)) {
          seen.add(key);
          nextRows.push(row);
        }
      }
      return { headers, rows: nextRows };
    }

    case 'filterRows': {
      const query = String(transform.query ?? '').trim().toLowerCase();
      if (!query) {
        return { headers, rows };
      }
      const hasCol =
        colIdx !== null && colIdx !== undefined && Number.isInteger(colIdx) && colIdx >= 0 && colIdx < headers.length;
      const nextRows = rows.filter((row) => {
        if (hasCol) {
          return String(row[colIdx] ?? '').toLowerCase().includes(query);
        }
        return row.some((cell) => String(cell ?? '').toLowerCase().includes(query));
      });
      return { headers, rows: nextRows };
    }

    case 'selectColumns': {
      const rawIndices = Array.isArray(transform.indices) ? transform.indices : [];
      const validIndices = rawIndices.filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < headers.length
      );
      const renamed = transform.renamedHeaders;

      const nextHeaders = validIndices.map((srcIdx, pos) => {
        let customName;
        if (Array.isArray(renamed)) {
          customName = renamed[pos];
        } else if (renamed && typeof renamed === 'object') {
          customName = renamed[srcIdx];
        }
        const trimmed = typeof customName === 'string' ? customName.trim() : '';
        return trimmed || headers[srcIdx];
      });

      const nextRows = rows.map((row) => validIndices.map((srcIdx) => row[srcIdx] ?? ''));
      return { headers: nextHeaders, rows: nextRows };
    }

    default:
      return { headers, rows };
  }
}

/**
 * Apply an ordered pipeline of non-mutating data-cleaning transforms.
 * Invalid regexes record a structured error and fall back cleanly without crashing.
 * @param {string[]} headers
 * @param {unknown[][]} rows
 * @param {Array<Record<string, any>>} [transforms=[]]
 * @returns {{ headers: string[], rows: unknown[][], errors: Array<{ index: number, type: string, message: string }> }}
 */
export function applyTransforms(headers, rows, transforms = []) {
  let currentHeaders = Array.isArray(headers) ? [...headers] : [];
  let currentRows = Array.isArray(rows) ? rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [];
  const errors = [];

  if (!Array.isArray(transforms) || transforms.length === 0) {
    return { headers: currentHeaders, rows: currentRows, errors };
  }

  for (let i = 0; i < transforms.length; i++) {
    const result = applySingleTransform(currentHeaders, currentRows, transforms[i], i, errors);
    currentHeaders = result.headers;
    currentRows = result.rows;
  }

  return { headers: currentHeaders, rows: currentRows, errors };
}
