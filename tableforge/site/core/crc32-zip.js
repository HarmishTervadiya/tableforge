const textEncoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Normalize input data to a Uint8Array.
 * @param {Uint8Array | string} data
 * @returns {Uint8Array}
 */
function toBytes(data) {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (typeof data === 'string') {
    return textEncoder.encode(data);
  }
  throw new TypeError('ZIP entry data must be a Uint8Array or string');
}

/**
 * Compute standard IEEE 802.3 CRC-32 checksum for bytes or UTF-8 string.
 * @param {Uint8Array | string} bytes
 * @returns {number} Unsigned 32-bit CRC-32 integer
 */
export function crc32(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : toBytes(bytes);
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Convert a JS Date into packed MS-DOS time and date fields.
 * @param {Date} [date]
 * @returns {{ dosTime: number, dosDate: number }}
 */
function toDosDateTime(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = d.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Build a ZIP archive using Store compression (method 0) and UTF-8 filenames.
 * Works identically in Node and browser environments without dependencies.
 * @param {Array<{ name: string, data: Uint8Array | string, date?: Date }>} entries
 * @returns {Uint8Array}
 */
export function buildZip(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('buildZip expects an array of entries');
  }

  const prepared = [];
  let localSectionSize = 0;
  let centralSectionSize = 0;

  for (const entry of entries) {
    const nameStr = String(entry?.name ?? '').replace(/^\/+/, '');
    if (!nameStr) {
      throw new Error('ZIP entry name cannot be empty');
    }
    const nameBytes = textEncoder.encode(nameStr);
    const dataBytes = toBytes(entry.data ?? new Uint8Array(0));
    const crc = crc32(dataBytes);
    const { dosTime, dosDate } = toDosDateTime(entry.date);

    const localOffset = localSectionSize;
    localSectionSize += 30 + nameBytes.length + dataBytes.length;
    centralSectionSize += 46 + nameBytes.length;

    prepared.push({
      nameBytes,
      dataBytes,
      crc,
      dosTime,
      dosDate,
      localOffset,
    });
  }

  const eocdSize = 22;
  const totalSize = localSectionSize + centralSectionSize + eocdSize;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  let cursor = 0;

  // Write Local File Headers and file payloads
  for (const item of prepared) {
    const { nameBytes, dataBytes, crc, dosTime, dosDate } = item;
    view.setUint32(cursor, 0x04034b50, true); // Local file header signature
    view.setUint16(cursor + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(cursor + 6, 0x0800, true); // General purpose bit flag (UTF-8)
    view.setUint16(cursor + 8, 0, true); // Compression method (0 = Store)
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, crc, true);
    view.setUint32(cursor + 18, dataBytes.length, true); // Compressed size
    view.setUint32(cursor + 22, dataBytes.length, true); // Uncompressed size
    view.setUint16(cursor + 26, nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true); // Extra field length
    cursor += 30;

    output.set(nameBytes, cursor);
    cursor += nameBytes.length;

    output.set(dataBytes, cursor);
    cursor += dataBytes.length;
  }

  const centralDirOffset = cursor;

  // Write Central Directory Headers
  for (const item of prepared) {
    const { nameBytes, dataBytes, crc, dosTime, dosDate, localOffset } = item;
    view.setUint32(cursor, 0x02014b50, true); // Central file header signature
    view.setUint16(cursor + 4, 20, true); // Version made by
    view.setUint16(cursor + 6, 20, true); // Version needed to extract
    view.setUint16(cursor + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(cursor + 10, 0, true); // Store
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, crc, true);
    view.setUint32(cursor + 20, dataBytes.length, true);
    view.setUint32(cursor + 24, dataBytes.length, true);
    view.setUint16(cursor + 28, nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // Extra field length
    view.setUint16(cursor + 32, 0, true); // File comment length
    view.setUint16(cursor + 34, 0, true); // Disk number start
    view.setUint16(cursor + 36, 0, true); // Internal file attributes
    view.setUint32(cursor + 38, 0, true); // External file attributes
    view.setUint32(cursor + 42, localOffset, true);
    cursor += 46;

    output.set(nameBytes, cursor);
    cursor += nameBytes.length;
  }

  // Write End of Central Directory Record
  view.setUint32(cursor, 0x06054b50, true); // EOCD signature
  view.setUint16(cursor + 4, 0, true); // Number of this disk
  view.setUint16(cursor + 6, 0, true); // Disk where central directory starts
  view.setUint16(cursor + 8, prepared.length, true); // Entries on this disk
  view.setUint16(cursor + 10, prepared.length, true); // Total entries
  view.setUint32(cursor + 12, centralSectionSize, true);
  view.setUint32(cursor + 16, centralDirOffset, true);
  view.setUint16(cursor + 20, 0, true); // Comment length

  return output;
}
