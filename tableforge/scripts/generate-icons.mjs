import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SIZES = [16, 32, 48, 128];

/** Precomputed IEEE 802.3 CRC32 lookup table for PNG chunks. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // standard filter
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - (halfW - radius);
  const qy = Math.abs(py - cy) - (halfH - radius);
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - radius;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function blendOver(dst, src) {
  const sa = src[3];
  const da = dst[3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (src[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (src[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (src[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

/**
 * Sample normalized coordinates (u, v in [0, 1]) for the TableForge emblem:
 * Rounded deep-slate card (#161c24) with Ledger Verdigris (#127a5c / #20a880)
 * header accent and warm archival ledger (#f7f5ee / #d6efe5) 3x3 table cells.
 */
function sampleEmblem(u, v, size) {
  const aa = 1.15 / size;

  // Rounded card bounds
  const cardDist = sdRoundedBox(u, v, 0.5, 0.5, 0.45, 0.45, 0.17);
  const cardAlpha = clamp01(0.5 - cardDist / aa);
  if (cardAlpha <= 0) return [0, 0, 0, 0];

  // Deep slate tile gradient (#1c242e -> #161c24)
  const diag = clamp01(u * 0.55 + v * 0.45);
  let bgR = lerp(28, 22, diag);
  let bgG = lerp(36, 28, diag);
  let bgB = lerp(46, 36, diag);

  // Subtle Ledger Verdigris sheen in top-left/header region (#127a5c)
  const glowDist = Math.hypot(u - 0.25, v - 0.22);
  const glow = clamp01(1 - glowDist / 0.65) * 0.22;
  bgR = lerp(bgR, 18, glow);
  bgG = lerp(bgG, 122, glow);
  bgB = lerp(bgB, 92, glow);

  // Subtle 1px inner border highlight on card (#d6efe5 tint)
  const innerBorderDist = Math.abs(cardDist + 0.022);
  const borderAlpha = clamp01(1 - innerBorderDist / (aa * 1.4)) * 0.24;
  let pixel = [bgR / 255, bgG / 255, bgB / 255, cardAlpha];
  if (borderAlpha > 0) {
    pixel = blendOver(pixel, [214 / 255, 239 / 255, 229 / 255, borderAlpha * cardAlpha]);
  }

  // Outer frame for spreadsheet table inside the card
  const gridLeft = 0.21;
  const gridTop = 0.24;
  const gridWidth = 0.58;
  const gridHeight = 0.52;
  const cols = 3;
  const rows = 3;
  const gap = size <= 16 ? 0.045 : 0.032;
  const cellW = (gridWidth - gap * (cols - 1)) / cols;
  const cellH = (gridHeight - gap * (rows - 1)) / rows;
  const cellRadius = size <= 16 ? 0.018 : 0.024;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cx = gridLeft + c * (cellW + gap) + cellW / 2;
      const cy = gridTop + r * (cellH + gap) + cellH / 2;
      const d = sdRoundedBox(u, v, cx, cy, cellW / 2, cellH / 2, cellRadius);
      const a = clamp01(0.5 - d / aa);
      if (a <= 0) continue;

      let color;
      if (r === 0) {
        // Header row: Ledger Verdigris (#127a5c -> #20a880)
        const t = c / (cols - 1);
        color = [
          lerp(18, 32, t) / 255,
          lerp(122, 168, t) / 255,
          lerp(92, 128, t) / 255,
          a * 0.98,
        ];
      } else if (c === 0) {
        // First column: soft verdigris ledger tint (#d6efe5)
        color = [214 / 255, 239 / 255, 229 / 255, a * 0.95];
      } else if (r === 2 && c === 2) {
        // Bottom-right active forged cell: Ledger Verdigris accent (#20a880)
        color = [32 / 255, 168 / 255, 128 / 255, a * 0.98];
      } else {
        // Data cells: warm archival ledger paper (#f7f5ee)
        color = [247 / 255, 245 / 255, 238 / 255, a * 0.92];
      }
      pixel = blendOver(pixel, color);
    }
  }

  return pixel;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const sub = 4; // 4x4 supersampling for clean anti-aliased edges
  const invSub2 = 1 / (sub * sub);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const u = (x + (sx + 0.5) / sub) / size;
          const v = (y + (sy + 0.5) / sub) / size;
          const [r, g, b, a] = sampleEmblem(u, v, size);
          rAcc += r * a;
          gAcc += g * a;
          bAcc += b * a;
          aAcc += a;
        }
      }

      const outA = aAcc * invSub2;
      const idx = (y * size + x) * 4;
      if (outA > 0.001) {
        rgba[idx] = Math.round(clamp01(rAcc * invSub2 / outA) * 255);
        rgba[idx + 1] = Math.round(clamp01(gAcc * invSub2 / outA) * 255);
        rgba[idx + 2] = Math.round(clamp01(bAcc * invSub2 / outA) * 255);
        rgba[idx + 3] = Math.round(clamp01(outA) * 255);
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function main() {
  const iconsDir = path.join(ROOT, 'assets', 'icons');
  const siteDir = path.join(ROOT, 'site');
  fs.mkdirSync(iconsDir, { recursive: true });
  fs.mkdirSync(siteDir, { recursive: true });

  const written = [];
  for (const size of SIZES) {
    const png = renderIcon(size);
    const outPath = path.join(iconsDir, `icon-${size}.png`);
    fs.writeFileSync(outPath, png);
    written.push({ path: outPath, bytes: png.length });

    if (size === 128) {
      const siteIconPath = path.join(siteDir, 'icon-128.png');
      fs.writeFileSync(siteIconPath, png);
      written.push({ path: siteIconPath, bytes: png.length });
    }
  }

  for (const item of written) {
    console.log(`Generated ${item.path} (${item.bytes} bytes)`);
  }
}

main();
