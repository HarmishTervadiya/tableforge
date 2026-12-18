const PLAIN_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+@\t\r]/;

/**
 * Neutralize spreadsheet formula injection characters in CSV cells.
 * Prefixes "'" when a value begins with =, +, @, \t, \r, or non-numeric -.
 * @param {unknown} value
 * @returns {string}
 */
function formatCsvValue(value, neutralizeFormulas) {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }

  let str = String(value);
  if (neutralizeFormulas && str.length > 0) {
    if (FORMULA_PREFIX_RE.test(str)) {
      str = `'${str}`;
    } else if (str.startsWith('-')) {
      const isPlainNumber = PLAIN_NUMBER_RE.test(str) && Number.isFinite(Number(str));
      if (!isPlainNumber) {
        str = `'${str}`;
      }
    }
  }
  return str;
}

/**
 * Quote a CSV field according to RFC 4180.
 * @param {string} field
 * @returns {string}
 */
function quoteCsvField(field) {
  if (/[",\r\n]/.test(field)) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}

/**
 * Ensure header keys are non-empty and unique for JSON object serialization.
 * @param {unknown[]} headers
 * @returns {string[]}
 */
function buildUniqueKeys(headers) {
  const safe = Array.isArray(headers) ? headers : [];
  const used = new Set();
  return safe.map((raw, idx) => {
    const trimmed = String(raw ?? '').trim();
    const base = trimmed || `column_${idx + 1}`;
    let candidate = base;
    let counter = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${counter}`;
      counter += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

/**
 * Sanitize and quote a SQL identifier safely.
 * @param {string} raw
 * @param {string} fallback
 * @returns {string}
 */
function sanitizeSqlIdentifier(raw, fallback) {
  let cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleaned) {
    cleaned = fallback;
  }
  if (/^[0-9]/.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned;
}

/**
 * Format a JS value as an ANSI SQL literal.
 * @param {unknown} value
 * @returns {string}
 */
function formatSqlLiteral(value) {
  if (value === null || value === undefined) {
    return 'NULL';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  const str = String(value).replace(/\u0000/g, '');
  return `'${str.replace(/'/g, "''")}'`;
}

/**
 * Export table data to RFC 4180 CSV with optional UTF-8 BOM and formula neutralization.
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @param {{ bom?: boolean, neutralizeFormulas?: boolean }} [options]
 * @returns {string}
 */
export function toCsv(headers, rows, { bom = true, neutralizeFormulas = true } = {}) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const colCount = safeHeaders.length;

  const lines = [];
  if (colCount > 0) {
    lines.push(
      safeHeaders.map((h) => quoteCsvField(formatCsvValue(h, neutralizeFormulas))).join(',')
    );
  }

  for (const row of safeRows) {
    const arr = Array.isArray(row) ? row : [];
    const width = Math.max(colCount, arr.length);
    const cells = [];
    for (let i = 0; i < width; i++) {
      cells.push(quoteCsvField(formatCsvValue(arr[i], neutralizeFormulas)));
    }
    lines.push(cells.join(','));
  }

  const body = lines.join('\r\n');
  return bom ? `\uFEFF${body}` : body;
}

/**
 * Export table data to tab-separated values (TSV).
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @returns {string}
 */
export function toTsv(headers, rows) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const colCount = safeHeaders.length;

  const cleanTsv = (val) => {
    if (val === null || val === undefined) {
      return '';
    }
    return String(val).replace(/[\t\r\n]+/g, ' ');
  };

  const lines = [];
  if (colCount > 0) {
    lines.push(safeHeaders.map(cleanTsv).join('\t'));
  }
  for (const row of safeRows) {
    const arr = Array.isArray(row) ? row : [];
    const width = Math.max(colCount, arr.length);
    const cells = [];
    for (let i = 0; i < width; i++) {
      cells.push(cleanTsv(arr[i]));
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

/**
 * Export table data to a GitHub-Flavored Markdown table.
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @returns {string}
 */
export function toMarkdown(headers, rows) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const maxRowWidth = safeRows.reduce(
    (max, r) => (Array.isArray(r) && r.length > max ? r.length : max),
    0
  );
  const colCount = Math.max(safeHeaders.length, maxRowWidth);
  if (colCount === 0) {
    return '';
  }

  const escapeMd = (val) => {
    if (val === null || val === undefined) {
      return '';
    }
    return String(val)
      .replace(/\r?\n/g, '<br>')
      .replace(/\|/g, '\\|');
  };

  const headerCells = [];
  const sepCells = [];
  for (let i = 0; i < colCount; i++) {
    headerCells.push(escapeMd(safeHeaders[i] ?? `Column ${i + 1}`));
    sepCells.push('---');
  }

  const lines = [
    `| ${headerCells.join(' | ')} |`,
    `| ${sepCells.join(' | ')} |`,
  ];

  for (const row of safeRows) {
    const arr = Array.isArray(row) ? row : [];
    const cells = [];
    for (let i = 0; i < colCount; i++) {
      cells.push(escapeMd(arr[i]));
    }
    lines.push(`| ${cells.join(' | ')} |`);
  }

  return lines.join('\n');
}

/**
 * Export table data to JSON ('objects' or 'arrays' mode) with safe duplicate header handling.
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @param {'objects' | 'arrays'} [mode='objects']
 * @returns {string}
 */
export function toJson(headers, rows, mode = 'objects') {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];

  if (mode === 'arrays') {
    const normalized = safeRows.map((row) => {
      const arr = Array.isArray(row) ? row : [];
      return safeHeaders.map((_, idx) => arr[idx] ?? '');
    });
    return JSON.stringify([safeHeaders.map((h) => h ?? ''), ...normalized], null, 2);
  }

  const keys = buildUniqueKeys(safeHeaders);
  const objects = safeRows.map((row) => {
    const arr = Array.isArray(row) ? row : [];
    const obj = {};
    for (let i = 0; i < keys.length; i++) {
      obj[keys[i]] = arr[i] ?? '';
    }
    for (let i = keys.length; i < arr.length; i++) {
      obj[`column_${i + 1}`] = arr[i] ?? '';
    }
    return obj;
  });

  return JSON.stringify(objects, null, 2);
}

/**
 * Export table data to an ANSI SQL INSERT statement with sanitized identifiers and escaped literals.
 * @param {string} tableName
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @returns {string}
 */
export function toSqlInsert(tableName, headers, rows) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeHeaders.length === 0 || safeRows.length === 0) {
    return '';
  }

  const tableIdent = sanitizeSqlIdentifier(tableName, 'table_data');

  const usedCols = new Set();
  const colIdents = safeHeaders.map((h, i) => {
    const base = sanitizeSqlIdentifier(String(h ?? ''), `col_${i + 1}`);
    let candidate = base;
    let suffix = 2;
    while (usedCols.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedCols.add(candidate.toLowerCase());
    return `"${candidate}"`;
  });

  const valueTuples = safeRows.map((row) => {
    const arr = Array.isArray(row) ? row : [];
    const literals = safeHeaders.map((_, i) => formatSqlLiteral(arr[i]));
    return `  (${literals.join(', ')})`;
  });

  return `INSERT INTO "${tableIdent}" (${colIdents.join(', ')}) VALUES\n${valueTuples.join(',\n')};`;
}
