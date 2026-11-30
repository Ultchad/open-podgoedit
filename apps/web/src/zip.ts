// Minimal ZIP writer (no third-party dependency).
//
// Produces a standard, uncompressed ZIP 2.0 archive with a central directory:
// one local header + stored file data per entry, then the central-directory
// entries and the end-of-central-directory record. Only used for small text
// exports (a playlist of `.pgp` presets), so "stored" (no compression) keeps it
// simple and dependency-free.

const CRC_TABLE: Uint32Array = (() => {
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

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

export interface ZipEntry {
  /** Path inside the archive, e.g. `Lead Tone.pgp`. */
  name: string;
  /** File bytes (the `.pgp` text encoded as UTF-8). */
  data: Uint8Array;
}

/** Build a ZIP archive byte string from `entries`. */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const chunk = new Uint8Array(0);
  let data = chunk;
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    // Local file header (30 bytes) + name + data.
    const parts: Uint8Array[] = [
      u32(0x04034b50),
      u16(20), // version needed
      u16(0), // general purpose bit flag
      u16(0), // compression method: stored
      u16(0), // mod time
      u16(0x21), // mod date (1980-01-01)
      u32(crc),
      u32(size),
      u32(size),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
    ];
    const localSize = parts.reduce((sum, part) => sum + part.length, 0);
    const local = new Uint8Array(localSize);
    let pos = 0;
    for (const part of parts) {
      local.set(part, pos);
      pos += part.length;
    }

    // Central directory entry (46 bytes) + name.
    const centrals: Uint8Array[] = [
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0x21),
      u32(crc),
      u32(size),
      u32(size),
      u16(nameBytes.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      nameBytes,
    ];
    const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
    const centralEntry = new Uint8Array(centralSize);
    pos = 0;
    for (const part of centrals) {
      centralEntry.set(part, pos);
      pos += part.length;
    }
    central.push(centralEntry);

    const joined = new Uint8Array(data.length + local.length + entry.data.length);
    joined.set(data, 0);
    joined.set(local, data.length);
    joined.set(entry.data, data.length + local.length);
    data = joined;
    offset += local.length + entry.data.length;
  }

  const centralData = new Uint8Array(
    central.reduce((sum, part) => sum + part.length, 0),
  );
  let cPos = 0;
  for (const part of central) {
    centralData.set(part, cPos);
    cPos += part.length;
  }

  const eocd = new Uint8Array(22);
  new DataView(eocd.buffer).setUint32(0, 0x06054b50, true);
  const view = new DataView(eocd.buffer);
  view.setUint16(4, 0, true); // disk
  view.setUint16(6, 0, true); // central dir start disk
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralData.length, true);
  view.setUint32(16, data.length, true);
  view.setUint16(20, 0, true);

  const out = new Uint8Array(
    data.length + centralData.length + eocd.length,
  );
  out.set(data, 0);
  out.set(centralData, data.length);
  out.set(eocd, data.length + centralData.length);
  return out;
}