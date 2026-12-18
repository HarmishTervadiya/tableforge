import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildZip } from '../src/core/crc32-zip.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SRC_CORE_DIR = path.join(ROOT_DIR, 'src', 'core');
const SRC_EXT_DIR = path.join(ROOT_DIR, 'src', 'ext');
const ASSETS_ICONS_DIR = path.join(ROOT_DIR, 'assets', 'icons');
const SITE_CORE_DIR = path.join(ROOT_DIR, 'site', 'core');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const DETERMINISTIC_DATE = new Date('2026-01-01T00:00:00.000Z');

/**
 * Copy all matching files from srcDir to destDir cleanly.
 * @param {string} srcDir
 * @param {string} destDir
 * @param {(filename: string) => boolean} [filterFn]
 */
function copyDirectoryFiles(srcDir, destDir, filterFn = () => true) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!filterFn(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryFiles(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Collect all files under dirPath deterministically with POSIX relative paths.
 * @param {string} dirPath
 * @param {string} [baseDir=dirPath]
 * @returns {Array<{ name: string, data: Uint8Array, date: Date }>}
 */
function collectZipEntries(dirPath, baseDir = dirPath) {
  const entries = [];
  const items = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    const fullPath = path.join(dirPath, item.name);
    if (item.isDirectory()) {
      entries.push(...collectZipEntries(fullPath, baseDir));
    } else if (item.isFile()) {
      const relPath = path.relative(baseDir, fullPath).split(path.sep).join('/');
      entries.push({
        name: relPath,
        data: new Uint8Array(fs.readFileSync(fullPath)),
        date: DETERMINISTIC_DATE,
      });
    }
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Generate browser-specific MV3 manifest JSON from the shared template.
 * @param {Record<string, any>} baseTemplate
 * @param {'edge' | 'firefox'} target
 * @returns {Record<string, any>}
 */
function buildTargetManifest(baseTemplate, target) {
  const manifest = structuredClone(baseTemplate);

  if (target === 'edge') {
    const perms = Array.isArray(manifest.permissions) ? [...manifest.permissions] : [];
    if (!perms.includes('sidePanel')) {
      perms.push('sidePanel');
    }
    manifest.permissions = perms;
    manifest.side_panel = {
      default_path: 'panel.html?mode=sidebar',
    };
    manifest.background = {
      service_worker: 'background.js',
      type: 'module',
    };
    return manifest;
  }

  if (target === 'firefox') {
    manifest.sidebar_action = {
      default_panel: 'panel.html?mode=sidebar',
      default_title: 'TableForge',
      default_icon: {
        '16': 'icons/icon-16.png',
        '32': 'icons/icon-32.png',
        '48': 'icons/icon-48.png',
        '128': 'icons/icon-128.png',
      },
    };
    manifest.background = {
      scripts: ['background.js'],
      type: 'module',
    };
    manifest.browser_specific_settings = {
      gecko: {
        id: 'tableforge@harmishtervadiya.github.io',
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
    };
    return manifest;
  }

  throw new Error(`Unsupported extension build target: ${target}`);
}

/**
 * Build site/core/, dist/edge/, dist/firefox/, and deterministic ZIP packages.
 * @returns {{ version: string, edgeZip: string, firefoxZip: string }}
 */
export function buildAll() {
  const templatePath = path.join(SRC_EXT_DIR, 'manifest.template.json');
  const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
  const version = String(template.version || '1.0.0');

  // 1. Sync src/core/ -> site/core/
  fs.rmSync(SITE_CORE_DIR, { recursive: true, force: true });
  copyDirectoryFiles(SRC_CORE_DIR, SITE_CORE_DIR, (name) => name.endsWith('.js'));

  // 2. Build Edge & Firefox extension bundles
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const outputs = {};

  for (const target of ['edge', 'firefox']) {
    const targetDir = path.join(DIST_DIR, target);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });

    copyDirectoryFiles(SRC_EXT_DIR, targetDir, (name) => name !== 'manifest.template.json');
    copyDirectoryFiles(SRC_CORE_DIR, path.join(targetDir, 'core'), (name) => name.endsWith('.js'));
    copyDirectoryFiles(
      ASSETS_ICONS_DIR,
      path.join(targetDir, 'icons'),
      (name) => /^icon-\d+\.png$/i.test(name)
    );

    const manifest = buildTargetManifest(template, target);
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    const zipFilename = `tableforge-${target}-v${version}.zip`;
    const zipPath = path.join(DIST_DIR, zipFilename);
    const zipEntries = collectZipEntries(targetDir);
    const zipBytes = buildZip(zipEntries);
    fs.writeFileSync(zipPath, zipBytes);
    outputs[target] = zipPath;
  }

  return {
    version,
    edgeZip: outputs.edge,
    firefoxZip: outputs.firefox,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const result = buildAll();
  console.log(`Built TableForge v${result.version}:`);
  console.log(`- Edge ZIP: ${result.edgeZip}`);
  console.log(`- Firefox ZIP: ${result.firefoxZip}`);
}
