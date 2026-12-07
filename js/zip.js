// Minimal ZIP reader and writer.
// Unchanged entries are copied in their original compressed form; changed ones are re-compressed.
// File dates are set to 1 Jan 1980 so the ZIP itself doesn't reveal when it was made.
const table = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(d) { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = table[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const run = async (bytes, t) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(t)).arrayBuffer());

export function readZip(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), dec = new TextDecoder();
  let e = b.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("This file seems to be damaged.");
  const count = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nl));
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    entries.push({ name, method, crc, usize, raw: b.subarray(start, start + csize) });
    p += 46 + nl + xl + cl;
  }
  return entries;
}
export async function entryData(e) {
  if (e.data) return e.data;
  e.data = e.method === 0 ? e.raw : await run(e.raw, new DecompressionStream("deflate-raw"));
  return e.data;
}
export async function entryText(e) { return new TextDecoder().decode(await entryData(e)); }

// files: [{name, blob}] (stored) or entries from readZip, optionally with new `data` (re-compressed).
export async function makeZip(files, compressChanged = false) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    let raw, method, crc, usize;
    if (f.raw && !f.changed) ({ raw, method, crc, usize } = f);
    else {
      const data = f.data || new Uint8Array(await f.blob.arrayBuffer());
      crc = crc32(data); usize = data.length;
      if (compressChanged) { raw = await run(data, new CompressionStream("deflate-raw")); method = 8; } else { raw = data; method = 0; }
    }
    const name = enc.encode(f.name);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
    h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, raw.length, true);
    h.setUint32(22, usize, true); h.setUint16(26, name.length, true);
    parts.push(h.buffer, name, raw);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true);
    c.setUint32(20, raw.length, true); c.setUint32(24, usize, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(c.buffer, name);
    offset += 30 + name.length + raw.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e.buffer], { type: "application/zip" });
}
