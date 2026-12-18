import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_EXT_DIR = path.join(ROOT_DIR, 'src', 'ext');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SITE_CORE_DIR = path.join(ROOT_DIR, 'site', 'core');

const REQUIRED_CORE_FILES = [
  'config.js',
  'table-normalizer.js',
  'cleaner.js',
  'exporters.js',
  'xlsx-writer.js',
  'crc32-zip.js',
  'license.js',
];

const REQUIRED_ICONS = [
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-128.png',
];

test('src/ext/*.js and panel.html pass AMO safety static scan (zero innerHTML, eval, new Function, inline scripts)', () => {
  const files = fs.readdirSync(SRC_EXT_DIR);
  const jsFiles = files.filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length >= 3, 'Expected background.js, content.js, and panel.js');

  const forbiddenPatterns = [
    { name: 'innerHTML', re: /\binnerHTML\b/ },
    { name: 'outerHTML', re: /\bouterHTML\b/ },
    { name: 'insertAdjacentHTML', re: /\binsertAdjacentHTML\b/ },
    { name: 'document.write', re: /\bdocument\.write\b/ },
    { name: 'eval(', re: /\beval\s*\(/ },
    { name: 'new Function', re: /\bnew\s+Function\b/ },
  ];

  for (const file of jsFiles) {
    const content = fs.readFileSync(path.join(SRC_EXT_DIR, file), 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.equal(
        pat.re.test(content),
        false,
        `Forbidden pattern ${pat.name} found in src/ext/${file}`
      );
    }
  }

  const panelHtml = fs.readFileSync(path.join(SRC_EXT_DIR, 'panel.html'), 'utf8');
  assert.equal(/\son[a-z]+\s*=/i.test(panelHtml), false, 'Inline event handler found in panel.html');
  const scriptTags = panelHtml.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [];
  for (const tag of scriptTags) {
    assert.match(tag, /<script\b[^>]*\bsrc="panel\.js"[^>]*><\/script>/i);
  }
});

test('build script produces deterministic dist/edge, dist/firefox, site/core, and valid ZIPs', () => {
  execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build.mjs')], {
    cwd: ROOT_DIR,
    stdio: 'pipe',
  });

  // Verify site/core synced
  for (const coreFile of REQUIRED_CORE_FILES) {
    assert.equal(
      fs.existsSync(path.join(SITE_CORE_DIR, coreFile)),
      true,
      `Missing site/core/${coreFile}`
    );
  }

  // Verify Edge manifest and files
  const edgeDir = path.join(DIST_DIR, 'edge');
  const edgeManifest = JSON.parse(fs.readFileSync(path.join(edgeDir, 'manifest.json'), 'utf8'));
  assert.equal(edgeManifest.manifest_version, 3);
  assert.equal(edgeManifest.version, '1.0.0');
  assert.equal(edgeManifest.side_panel?.default_path, 'panel.html?mode=sidebar');
  assert.ok(edgeManifest.permissions.includes('sidePanel'));
  assert.deepEqual(edgeManifest.optional_host_permissions, ['*://*/*']);
  assert.equal(edgeManifest.background?.service_worker, 'background.js');

  // Verify Firefox manifest and files
  const firefoxDir = path.join(DIST_DIR, 'firefox');
  const firefoxManifest = JSON.parse(
    fs.readFileSync(path.join(firefoxDir, 'manifest.json'), 'utf8')
  );
  assert.equal(firefoxManifest.manifest_version, 3);
  assert.equal(firefoxManifest.version, '1.0.0');
  assert.equal(firefoxManifest.sidebar_action?.default_panel, 'panel.html?mode=sidebar');
  assert.equal('browser_style' in firefoxManifest.sidebar_action, false);
  assert.deepEqual(firefoxManifest.background?.scripts, ['background.js']);
  assert.equal(
    firefoxManifest.browser_specific_settings?.gecko?.id,
    'tableforge@harmishtervadiya.github.io'
  );
  assert.equal(firefoxManifest.browser_specific_settings?.gecko?.strict_min_version, '140.0');
  assert.deepEqual(
    firefoxManifest.browser_specific_settings?.gecko?.data_collection_permissions,
    { required: ['none'] }
  );

  // Verify required assets and core files in both dist directories
  for (const targetDir of [edgeDir, firefoxDir]) {
    for (const rel of [
      'manifest.json',
      'background.js',
      'content.js',
      'panel.html',
      'panel.css',
      'panel.js',
      ...REQUIRED_ICONS,
      ...REQUIRED_CORE_FILES.map((f) => path.join('core', f)),
    ]) {
      assert.equal(fs.existsSync(path.join(targetDir, rel)), true, `Missing ${rel} in ${targetDir}`);
    }
  }

  // Verify both ZIP bundles via Python zipfile
  const edgeZip = path.join(DIST_DIR, 'tableforge-edge-v1.0.0.zip');
  const firefoxZip = path.join(DIST_DIR, 'tableforge-firefox-v1.0.0.zip');
  assert.equal(fs.existsSync(edgeZip), true);
  assert.equal(fs.existsSync(firefoxZip), true);

  const edgeBytesBefore = fs.readFileSync(edgeZip);
  const firefoxBytesBefore = fs.readFileSync(firefoxZip);

  for (const zipPath of [edgeZip, firefoxZip]) {
    const out = execFileSync(
      'python',
      [
        '-c',
        [
          'import zipfile, sys, json',
          'with zipfile.ZipFile(sys.argv[1], "r") as zf:',
          '    bad = zf.testzip()',
          '    assert bad is None, f"Corrupt entry: {bad}"',
          '    print(json.dumps(zf.namelist()))',
        ].join('\n'),
        zipPath,
      ],
      { encoding: 'utf8' }
    );
    const names = JSON.parse(out.trim());
    assert.ok(names.includes('manifest.json'));
    assert.ok(names.includes('panel.html'));
    assert.ok(names.includes('panel.js'));
    assert.ok(names.includes('background.js'));
    assert.ok(names.includes('content.js'));
    assert.ok(names.includes('core/config.js'));
    assert.ok(names.includes('icons/icon-128.png'));
  }

  // Re-run build to verify deterministic ZIP output
  execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build.mjs')], {
    cwd: ROOT_DIR,
    stdio: 'pipe',
  });
  assert.equal(Buffer.compare(edgeBytesBefore, fs.readFileSync(edgeZip)), 0);
  assert.equal(Buffer.compare(firefoxBytesBefore, fs.readFileSync(firefoxZip)), 0);
});
