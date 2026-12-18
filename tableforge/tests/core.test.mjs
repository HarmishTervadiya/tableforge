import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CONFIG } from '../src/core/config.js';
import { crc32, buildZip } from '../src/core/crc32-zip.js';
import { buildXlsx } from '../src/core/xlsx-writer.js';
import { toCsv, toTsv, toMarkdown, toJson, toSqlInsert } from '../src/core/exporters.js';
import { applyTransforms } from '../src/core/cleaner.js';
import {
  normalizeTableMatrix,
  makeUniqueHeaders,
  extractHeaderAndRows,
  dedupeCapturedRows,
} from '../src/core/table-normalizer.js';
import {
  activateLicense,
  validateLicense,
  deactivateLicense,
  isProActive,
  needsRevalidation,
} from '../src/core/license.js';

test('crc32 computes IEEE 802.3 standard vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(''), 0x00000000);
});

test('buildZip creates valid ZIP archive readable by Python zipfile', () => {
  const zipBytes = buildZip([
    { name: 'hello.txt', data: 'Hello, TableForge! 🚀' },
    { name: 'nested/data.bin', data: new Uint8Array([1, 2, 3, 255]) },
  ]);

  const tmpFile = path.join(os.tmpdir(), `tableforge-zip-${Date.now()}.zip`);
  fs.writeFileSync(tmpFile, zipBytes);
  try {
    const out = execFileSync(
      'python',
      [
        '-c',
        [
          'import zipfile, sys, json',
          'with zipfile.ZipFile(sys.argv[1], "r") as zf:',
          '    assert zf.testzip() is None',
          '    names = zf.namelist()',
          '    txt = zf.read("hello.txt").decode("utf-8")',
          '    raw = list(zf.read("nested/data.bin"))',
          '    print(json.dumps({"names": names, "txt": txt, "raw": raw}))',
        ].join('\n'),
        tmpFile,
      ],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(out.trim());
    assert.deepEqual(parsed.names, ['hello.txt', 'nested/data.bin']);
    assert.equal(parsed.txt, 'Hello, TableForge! 🚀');
    assert.deepEqual(parsed.raw, [1, 2, 3, 255]);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('buildXlsx generates valid multi-sheet OOXML workbook with Python zipfile + ElementTree verification', () => {
  const longDup = 'Sales_Summary_2026_Q4_Region_North_Extra';
  const xlsxBytes = buildXlsx([
    {
      name: 'Prices: Q1/Q2?*[]\\',
      headers: ['SKU', 'Item & Notes <1>', 'Price', 'Zip', 'VeryLongHeader'.repeat(5)],
      rows: [
        ['A-1', 'Widget <"Pro"> & \'Lite\'\x00\x07', 1299.5, '00123', 'short'],
        ['A-2', 'Normal item', '42.50', '12345678901234567', 'ok'],
      ],
    },
    {
      name: longDup,
      headers: ['Col1'],
      rows: [['Row1']],
    },
    {
      name: longDup,
      headers: ['Col1'],
      rows: [['Row2']],
    },
  ]);

  const tmpFile = path.join(os.tmpdir(), `tableforge-wb-${Date.now()}.xlsx`);
  fs.writeFileSync(tmpFile, xlsxBytes);
  try {
    const out = execFileSync(
      'python',
      [
        '-c',
        [
          'import zipfile, sys, json, xml.etree.ElementTree as ET',
          'ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}',
          'with zipfile.ZipFile(sys.argv[1], "r") as zf:',
          '    assert zf.testzip() is None',
          '    for name in zf.namelist():',
          '        if name.endswith(".xml") or name.endswith(".rels"):',
          '            ET.fromstring(zf.read(name))',
          '    wb = ET.fromstring(zf.read("xl/workbook.xml"))',
          '    sheet_names = [s.attrib["name"] for s in wb.findall(".//m:sheet", ns)]',
          '    ws1 = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))',
          '    pane = ws1.find(".//m:pane", ns)',
          '    cols = [float(c.attrib["width"]) for c in ws1.findall(".//m:col", ns)]',
          '    cells = {c.attrib["r"]: (c.attrib.get("t"), c.attrib.get("s"), "".join(c.itertext())) for c in ws1.findall(".//m:c", ns)}',
          '    print(json.dumps({"sheet_names": sheet_names, "ySplit": pane.attrib["ySplit"], "cols": cols, "cells": cells}))',
        ].join('\n'),
        tmpFile,
      ],
      { encoding: 'utf8' }
    );
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.sheet_names.length, 3);
    assert.equal(parsed.sheet_names[0], 'Prices Q1Q2');
    assert.ok(parsed.sheet_names[1].length <= 31);
    assert.ok(parsed.sheet_names[2].length <= 31);
    assert.notEqual(parsed.sheet_names[1], parsed.sheet_names[2]);
    assert.equal(parsed.ySplit, '1');

    // Column widths clamped [10, 50]
    for (const w of parsed.cols) {
      assert.ok(w >= 10 && w <= 50, `Expected width in [10, 50], got ${w}`);
    }
    assert.equal(parsed.cols[4], 50);

    // Header style s="1"
    assert.equal(parsed.cells.A1[1], '1');
    // Numeric vs leading zero / >15-digit string
    assert.equal(parsed.cells.C2[0], 'n');
    assert.equal(parsed.cells.C2[2], '1299.5');
    assert.equal(parsed.cells.D2[0], 'inlineStr');
    assert.equal(parsed.cells.D2[2], '00123');
    assert.equal(parsed.cells.C3[0], 'n');
    assert.equal(parsed.cells.C3[2], '42.50');
    assert.equal(parsed.cells.D3[0], 'inlineStr');
    assert.equal(parsed.cells.D3[2], '12345678901234567');
    // Control chars stripped & XML entities unescaped cleanly
    assert.equal(parsed.cells.B2[2], 'Widget <"Pro"> & \'Lite\'');
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('exporters.toCsv supports BOM, RFC 4180 quoting, and formula neutralization', () => {
  const headers = ['Name', 'Formula', 'Negative', 'Notes'];
  const rows = [
    ['Alice, "Bob"', '=SUM(A1:A2)', -42.5, 'Line1\nLine2'],
    ['Cmd', '+1+1', '-1+1', '@EXEC'],
    ['Tab', '\tmalicious', '-100', '\rcmd'],
  ];

  const csvBom = toCsv(headers, rows);
  assert.ok(csvBom.startsWith('\uFEFF'));
  assert.ok(csvBom.includes('"Alice, ""Bob"""'));
  assert.ok(csvBom.includes("'=SUM(A1:A2)"));
  assert.ok(csvBom.includes("'+1+1"));
  assert.ok(csvBom.includes("'-1+1"));
  assert.ok(csvBom.includes("'@EXEC"));
  assert.ok(csvBom.includes("'\tmalicious"));
  assert.ok(csvBom.includes('"\'\rcmd"'));
  // Plain finite negatives must NOT be neutralized
  assert.ok(csvBom.includes(',-42.5,'));
  assert.ok(csvBom.includes(',-100,'));

  const csvNoGuard = toCsv(['Col'], [['=1+1']], { bom: false, neutralizeFormulas: false });
  assert.equal(csvNoGuard, 'Col\r\n=1+1');
});

test('exporters.toTsv, toMarkdown, toJson, and toSqlInsert format safely', () => {
  const headers = ['Name', 'Name', 'Notes'];
  const rows = [
    ['Ada', 'Lovelace', 'A|B\nC'],
    ["O'Reilly", null, 'Tab\there'],
  ];

  const tsv = toTsv(headers, rows);
  assert.equal(tsv, "Name\tName\tNotes\nAda\tLovelace\tA|B C\nO'Reilly\t\tTab here");

  const md = toMarkdown(headers, rows);
  assert.ok(md.startsWith('| Name | Name | Notes |\n| --- | --- | --- |'));
  assert.ok(md.includes('| Ada | Lovelace | A\\|B<br>C |'));

  const jsonObj = JSON.parse(toJson(headers, rows, 'objects'));
  assert.deepEqual(jsonObj[0], { Name: 'Ada', Name_2: 'Lovelace', Notes: 'A|B\nC' });
  const jsonArr = JSON.parse(toJson(headers, rows, 'arrays'));
  assert.equal(jsonArr.length, 3);
  assert.deepEqual(jsonArr[0], headers);

  const sql = toSqlInsert('99 my-table; DROP TABLE x;', ['id', 'id', 'note'], [
    [1, true, "O'Reilly"],
    [2, null, 'ok'],
  ]);
  assert.ok(sql.startsWith('INSERT INTO "_99_my_table_DROP_TABLE_x" ("id", "id_2", "note") VALUES'));
  assert.ok(sql.includes("(1, TRUE, 'O''Reilly')"));
  assert.ok(sql.includes("(2, NULL, 'ok')"));
  assert.equal(toSqlInsert('t', ['a'], []), '');
});

test('cleaner.applyTransforms runs all transforms non-mutatingly and handles invalid regex cleanly', () => {
  const origHeaders = [' Name ', 'Price', 'Location', 'Tag'];
  const origRows = [
    ['  Alice  ', '$1,299.50', 'San Francisco, CA', 'pro'],
    ['Bob', '₹ 4,500', 'Austin, TX', 'free'],
    ['Bob', '₹ 4,500', 'Austin, TX', 'free'],
    ['Charlie', '($1,200.00)', 'Remote', 'pro'],
    ['Dana', 'Free shipping', 'New York, NY', 'vip'],
  ];

  const snapshotHeaders = structuredClone(origHeaders);
  const snapshotRows = structuredClone(origRows);

  const res1 = applyTransforms(origHeaders, origRows, [
    { type: 'trim' },
    { type: 'stripCurrency', columnIndex: 1 },
    { type: 'dedupeRows', keyColumnIndex: null },
    { type: 'splitColumn', columnIndex: 2, delimiter: ', ', leftName: 'City', rightName: 'State' },
    { type: 'filterRows', query: '1299', columnIndex: 1 },
  ]);

  assert.deepEqual(origHeaders, snapshotHeaders);
  assert.deepEqual(origRows, snapshotRows);
  assert.equal(res1.errors.length, 0);
  assert.deepEqual(res1.headers, ['Name', 'Price', 'City', 'State', 'Tag']);
  assert.deepEqual(res1.rows, [['Alice', '1299.50', 'San Francisco', 'CA', 'pro']]);

  // Test dedupeRows by keyColumnIndex, stripCurrency fallback, selectColumns, and invalid regex
  const res2 = applyTransforms(origHeaders, origRows, [
    { type: 'trim' },
    { type: 'stripCurrency', columnIndex: 1 },
    { type: 'dedupeRows', keyColumnIndex: 0 },
    { type: 'regexReplace', columnIndex: 1, pattern: '[unclosed', flags: 'g', replacement: '' },
    { type: 'regexReplace', columnIndex: 3, pattern: '^pro$', flags: 'i', replacement: 'PRO' },
    { type: 'selectColumns', indices: [0, 1, 3], renamedHeaders: ['User', 'Amount', 'Tier'] },
  ]);

  assert.equal(res2.errors.length, 1);
  assert.equal(res2.errors[0].type, 'regexReplace');
  assert.deepEqual(res2.headers, ['User', 'Amount', 'Tier']);
  assert.deepEqual(res2.rows, [
    ['Alice', '1299.50', 'PRO'],
    ['Bob', '4500', 'free'],
    ['Charlie', '-1200.00', 'PRO'],
    ['Dana', 'Free shipping', 'vip'],
  ]);
});

test('table-normalizer expands spans, trims empty edges, deduplicates headers and multi-page rows', () => {
  const cellRows = [
    [{ text: '   ' }, { text: '' }, { text: '' }],
    [{ text: 'Region', rowspan: 2 }, { text: 'Q1', colspan: 2 }],
    [{ text: 'Jan' }, { text: 'Feb' }],
    [{ text: 'North' }, { text: '100' }, { text: '120' }],
    [{ text: ' ' }, { text: ' ' }, { text: ' ' }],
  ];

  const matrix = normalizeTableMatrix(cellRows);
  assert.deepEqual(matrix, [
    ['Region', 'Q1', 'Q1'],
    ['Region', 'Jan', 'Feb'],
    ['North', '100', '120'],
  ]);

  assert.deepEqual(makeUniqueHeaders(['Name', 'Name', '', 'Name (2)']), [
    'Name',
    'Name (2)',
    'Column 3',
    'Name (2) (2)',
  ]);

  const withThead = extractHeaderAndRows(
    [
      ['Name', 'Name', ''],
      ['A', 'B', 'C'],
    ],
    true
  );
  assert.deepEqual(withThead.headers, ['Name', 'Name (2)', 'Column 3']);
  assert.deepEqual(withThead.rows, [['A', 'B', 'C']]);

  const withoutThead = extractHeaderAndRows(
    [
      ['A', 'B'],
      ['C', 'D'],
    ],
    false
  );
  assert.deepEqual(withoutThead.headers, ['Column 1', 'Column 2']);
  assert.deepEqual(withoutThead.rows, [
    ['A', 'B'],
    ['C', 'D'],
  ]);

  const merged = dedupeCapturedRows(
    [
      ['A', '1'],
      ['B', '2'],
    ],
    [
      ['B', '2'],
      ['C', '3'],
      ['C', '3'],
      ['D', '4'],
    ]
  );
  assert.equal(merged.addedCount, 2);
  assert.deepEqual(merged.rows, [
    ['A', '1'],
    ['B', '2'],
    ['C', '3'],
    ['D', '4'],
  ]);
});

test('license.js handles Polar & Dodo activation, validation, offline grace, and network resilience', async () => {
  const t0 = 1_700_000_000_000;

  // Polar missing orgId
  const missingOrg = await activateLicense({
    key: 'TF-KEY-123',
    provider: 'polar',
    orgId: '',
    fetchImpl: async () => {
      throw new Error('should not call fetch');
    },
  });
  assert.equal(missingOrg.ok, false);

  // Polar activate + validate
  const polarFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/activate')) {
      assert.equal(body.organization_id, 'org_123');
      return new Response(
        JSON.stringify({ id: 'act_1', license_key: { status: 'granted', expires_at: null } }),
        { status: 200 }
      );
    }
    if (url.endsWith('/validate')) {
      return new Response(JSON.stringify({ status: 'granted' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const polarAct = await activateLicense({
    key: 'TF-POLAR-1',
    provider: 'polar',
    orgId: 'org_123',
    fetchImpl: polarFetch,
    nowMs: t0,
  });
  assert.equal(polarAct.ok, true);
  assert.equal(polarAct.record.activationId, 'act_1');
  assert.equal(isProActive(polarAct.record, t0), true);
  assert.equal(needsRevalidation(polarAct.record, t0), false);
  assert.equal(needsRevalidation(polarAct.record, t0 + 25 * 60 * 60 * 1000), true);

  // Offline grace window boundary
  assert.equal(isProActive(polarAct.record, t0 + CONFIG.OFFLINE_GRACE_MS), true);
  assert.equal(isProActive(polarAct.record, t0 + CONFIG.OFFLINE_GRACE_MS + 1), false);

  // Network error during revalidation preserves active offline grace
  const offlineValidate = await validateLicense(polarAct.record, {
    orgId: 'org_123',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
    nowMs: t0 + 2 * 24 * 60 * 60 * 1000,
  });
  assert.equal(offlineValidate.ok, false);
  assert.equal(offlineValidate.transient, true);
  assert.equal(isProActive(offlineValidate.record, t0 + 2 * 24 * 60 * 60 * 1000), true);

  // Hard revocation disables record
  const revokedValidate = await validateLicense(polarAct.record, {
    orgId: 'org_123',
    fetchImpl: async () =>
      new Response(JSON.stringify({ detail: 'License key revoked' }), { status: 404 }),
    nowMs: t0 + 3 * 24 * 60 * 60 * 1000,
  });
  assert.equal(revokedValidate.ok, false);
  assert.equal(revokedValidate.revoked, true);
  assert.equal(isProActive(revokedValidate.record, t0 + 3 * 24 * 60 * 60 * 1000), false);

  // Dodo activate + validate
  const dodoFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.includes('dodopayments.com/licenses/activate')) {
      assert.equal(body.license_key, 'DODO-KEY-1');
      return new Response(JSON.stringify({ id: 'inst_9', status: 'active' }), { status: 200 });
    }
    if (url.includes('dodopayments.com/licenses/validate')) {
      assert.equal(body.license_key_instance_id, 'inst_9');
      return new Response(JSON.stringify({ valid: true }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const dodoAct = await activateLicense({
    key: 'DODO-KEY-1',
    provider: 'dodo',
    productId: 'prod_1',
    fetchImpl: dodoFetch,
    nowMs: t0,
  });
  assert.equal(dodoAct.ok, true);
  assert.equal(dodoAct.record.activationId, 'inst_9');

  const dodoVal = await validateLicense(dodoAct.record, {
    fetchImpl: dodoFetch,
    nowMs: t0 + 1000,
  });
  assert.equal(dodoVal.ok, true);
  assert.equal(dodoVal.record.validatedAt, t0 + 1000);
});

test('license.js supports Dodo test_mode routing, product_id verification, and deactivateLicense', async () => {
  const t0 = 1_700_000_000_000;
  const seenRequests = [];

  const testFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seenRequests.push({ url, body });
    if (url === 'https://test.dodopayments.com/licenses/activate') {
      assert.equal(Object.hasOwn(body, 'product_id'), false);
      return new Response(
        JSON.stringify({
          id: 'inst_test_1',
          status: 'active',
          product: { product_id: 'prod_expected' },
        }),
        { status: 200 }
      );
    }
    if (url === 'https://test.dodopayments.com/licenses/validate') {
      return new Response(JSON.stringify({ valid: true }), { status: 200 });
    }
    if (url === 'https://test.dodopayments.com/licenses/deactivate') {
      return new Response(JSON.stringify({ deactivated: true }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  // product_id mismatch rejection
  const mismatch = await activateLicense({
    key: 'DODO-TEST-1',
    provider: 'dodo',
    environment: 'test_mode',
    productId: 'prod_other',
    fetchImpl: testFetch,
    nowMs: t0,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error, 'License key does not belong to this product.');

  // test_mode activation + validation + deactivation
  const activated = await activateLicense({
    key: 'DODO-TEST-1',
    provider: 'dodo',
    environment: 'test_mode',
    productId: 'prod_expected',
    fetchImpl: testFetch,
    nowMs: t0,
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.record.activationId, 'inst_test_1');

  const validated = await validateLicense(activated.record, {
    environment: 'test_mode',
    fetchImpl: testFetch,
    nowMs: t0 + 5000,
  });
  assert.equal(validated.ok, true);

  const deactivated = await deactivateLicense(activated.record, {
    environment: 'test_mode',
    fetchImpl: testFetch,
  });
  assert.equal(deactivated.ok, true);

  assert.deepEqual(
    seenRequests.map((r) => r.url),
    [
      'https://test.dodopayments.com/licenses/activate',
      'https://test.dodopayments.com/licenses/activate',
      'https://test.dodopayments.com/licenses/validate',
      'https://test.dodopayments.com/licenses/deactivate',
    ]
  );
  assert.deepEqual(seenRequests[3].body, {
    license_key: 'DODO-TEST-1',
    license_key_instance_id: 'inst_test_1',
  });

  // deactivateLicense skips non-Dodo or missing activationId cleanly
  const skippedPolar = await deactivateLicense(
    { provider: 'polar', key: 'POLAR-1', activationId: 'act_1' },
    { fetchImpl: async () => { throw new Error('should not fetch'); } }
  );
  assert.equal(skippedPolar.ok, false);
  assert.equal(skippedPolar.skipped, true);

  const skippedMissingId = await deactivateLicense(
    { provider: 'dodo', key: 'DODO-1', activationId: null },
    { fetchImpl: async () => { throw new Error('should not fetch'); } }
  );
  assert.equal(skippedMissingId.ok, false);
  assert.equal(skippedMissingId.skipped, true);

  // deactivateLicense gracefully ignores network failures
  const networkFail = await deactivateLicense(activated.record, {
    fetchImpl: async () => {
      throw new Error('Network offline');
    },
  });
  assert.equal(networkFail.ok, false);
  assert.equal(networkFail.error, 'Network offline');
});
