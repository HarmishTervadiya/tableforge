import { buildZip } from './crc32-zip.js';

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const INVALID_SHEET_CHARS = /[\\/?*[\]:]/g;
const CLEAN_NUMERIC_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/**
 * Strip illegal XML 1.0 control characters.
 * @param {string} value
 * @returns {string}
 */
function stripInvalidXmlChars(value) {
  return String(value).replace(INVALID_XML_CHARS, '');
}

/**
 * Escape XML text and attribute special characters.
 * @param {unknown} value
 * @returns {string}
 */
function escapeXml(value) {
  return stripInvalidXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Convert a 0-based column index into an Excel column letter (A, B, ..., Z, AA, ...).
 * @param {number} index
 * @returns {string}
 */
function columnRef(index) {
  let n = index + 1;
  let ref = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    ref = String.fromCharCode(65 + rem) + ref;
    n = Math.floor((n - 1) / 26);
  }
  return ref;
}

/**
 * Sanitize and deduplicate Excel worksheet names (<= 31 chars, case-insensitive unique).
 * @param {string} rawName
 * @param {Set<string>} usedLowerNames
 * @param {number} fallbackIndex
 * @returns {string}
 */
function sanitizeSheetName(rawName, usedLowerNames, fallbackIndex) {
  const cleaned = stripInvalidXmlChars(rawName ?? '')
    .replace(INVALID_SHEET_CHARS, '')
    .trim();

  let base = cleaned || `Sheet${fallbackIndex}`;
  if (base.length > 31) {
    base = base.slice(0, 31).trim() || `Sheet${fallbackIndex}`;
  }

  let candidate = base;
  let suffixNum = 2;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    const suffix = ` (${suffixNum})`;
    const maxBaseLen = Math.max(1, 31 - suffix.length);
    candidate = `${base.slice(0, maxBaseLen).trim()}${suffix}`;
    suffixNum += 1;
  }

  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Determine whether a cell value should be stored as an OOXML numeric cell.
 * Preserves leading-zero strings (e.g. '00123') and >15-digit IDs as text.
 * @param {unknown} value
 * @returns {string | null} Numeric string representation or null if text
 */
function asNumericLiteral(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'string') {
    if (!CLEAN_NUMERIC_RE.test(value)) {
      return null;
    }
    const digitsOnly = value.replace(/[-.]/g, '');
    if (digitsOnly.length > 15) {
      return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? value : null;
  }
  return null;
}

/**
 * Serialize a single OOXML <c> cell element.
 * @param {string} ref
 * @param {unknown} value
 * @param {number} styleIndex
 * @param {boolean} allowNumeric
 * @returns {string}
 */
function serializeCell(ref, value, styleIndex, allowNumeric) {
  if (value === null || value === undefined || value === '') {
    return styleIndex !== 0
      ? `<c r="${ref}" s="${styleIndex}" t="inlineStr"><is><t></t></is></c>`
      : `<c r="${ref}" s="${styleIndex}"/>`;
  }

  if (allowNumeric) {
    const numStr = asNumericLiteral(value);
    if (numStr !== null) {
      return `<c r="${ref}" s="${styleIndex}" t="n"><v>${numStr}</v></c>`;
    }
  }

  const text = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);
  const escaped = escapeXml(text);
  return `<c r="${ref}" s="${styleIndex}" t="inlineStr"><is><t xml:space="preserve">${escaped}</t></is></c>`;
}

/**
 * Compute column widths clamped to [10, 50] based on cell display lengths.
 * @param {string[]} headers
 * @param {unknown[][]} rows
 * @returns {number[]}
 */
function computeColumnWidths(headers, rows) {
  let maxCols = headers.length;
  for (const row of rows) {
    if (Array.isArray(row) && row.length > maxCols) {
      maxCols = row.length;
    }
  }

  const widths = new Array(maxCols).fill(10);
  for (let c = 0; c < maxCols; c++) {
    let longest = String(headers[c] ?? '').length;
    for (const row of rows) {
      const cell = row?.[c];
      if (cell !== null && cell !== undefined) {
        const len = String(cell).length;
        if (len > longest) {
          longest = len;
        }
      }
    }
    widths[c] = Math.min(50, Math.max(10, longest + 2));
  }
  return widths;
}

/**
 * Build worksheet XML for a single sheet.
 * @param {unknown[]} headers
 * @param {unknown[][]} rows
 * @returns {string}
 */
function buildWorksheetXml(headers, rows) {
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const widths = computeColumnWidths(safeHeaders, safeRows);

  const colsXml =
    widths.length > 0
      ? `<cols>${widths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
          .join('')}</cols>`
      : '';

  const rowXmlParts = [];
  let excelRowNum = 1;

  if (safeHeaders.length > 0) {
    const headerCells = safeHeaders
      .map((h, c) => serializeCell(`${columnRef(c)}${excelRowNum}`, h ?? '', 1, false))
      .join('');
    rowXmlParts.push(`<row r="${excelRowNum}">${headerCells}</row>`);
    excelRowNum += 1;
  }

  for (const row of safeRows) {
    const rowArr = Array.isArray(row) ? row : [];
    const colCount = Math.max(safeHeaders.length, rowArr.length);
    const cells = [];
    for (let c = 0; c < colCount; c++) {
      cells.push(serializeCell(`${columnRef(c)}${excelRowNum}`, rowArr[c], 0, true));
    }
    rowXmlParts.push(`<row r="${excelRowNum}">${cells.join('')}</row>`);
    excelRowNum += 1;
  }

  const sheetViewsXml =
    '<sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '</sheetView></sheetViews>';

  return (
    XML_HEADER +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    sheetViewsXml +
    colsXml +
    `<sheetData>${rowXmlParts.join('')}</sheetData>` +
    '</worksheet>'
  );
}

/**
 * Build xl/styles.xml with normal style (s="0") and bold shaded header style (s="1").
 * @returns {string}
 */
function buildStylesXml() {
  return (
    XML_HEADER +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="3">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '</cellXfs>' +
    '</styleSheet>'
  );
}

/**
 * Build a multi-sheet OOXML .xlsx archive in memory.
 * @param {Array<{ name?: string, headers?: unknown[], rows?: unknown[][] }>} sheets
 * @returns {Uint8Array}
 */
export function buildXlsx(sheets) {
  const inputSheets =
    Array.isArray(sheets) && sheets.length > 0
      ? sheets
      : [{ name: 'Sheet1', headers: [], rows: [] }];

  const usedNames = new Set();
  const normalizedSheets = inputSheets.map((sheet, idx) => ({
    name: sanitizeSheetName(sheet?.name, usedNames, idx + 1),
    headers: Array.isArray(sheet?.headers) ? sheet.headers : [],
    rows: Array.isArray(sheet?.rows) ? sheet.rows : [],
  }));

  const sheetOverrides = normalizedSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypesXml =
    XML_HEADER +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    sheetOverrides +
    '</Types>';

  const rootRelsXml =
    XML_HEADER +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookSheetsXml = normalizedSheets
    .map(
      (sheet, i) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join('');

  const workbookXml =
    XML_HEADER +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${workbookSheetsXml}</sheets>` +
    '</workbook>';

  const workbookSheetRels = normalizedSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join('');

  const workbookRelsXml =
    XML_HEADER +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    workbookSheetRels +
    `<Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>';

  const entries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
    { name: 'xl/styles.xml', data: buildStylesXml() },
  ];

  normalizedSheets.forEach((sheet, i) => {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: buildWorksheetXml(sheet.headers, sheet.rows),
    });
  });

  return buildZip(entries);
}
