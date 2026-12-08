// HEIC (iPhone photos) and AVIF. These are ISO-BMFF files: the EXIF and XMP metadata are "items"
// whose bytes are listed in the iloc box. Unpinned rewrites those bytes in place, so the file keeps
// the same size and layout and the picture data is never touched.
// The EXIF is read and rewritten with the same code as JPEG photos, through a stand-in JPEG wrapper.
import * as jpeg from "./analyze.js";
import { readSegments } from "./jpeg.js";
import { sha256, short, latin1 } from "./files.js";

function children(b, start, end) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
  for (let p = start; p + 8 <= end;) {
    let size = dv.getUint32(p), hdr = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    out.push({ type: latin1.decode(b.subarray(p + 4, p + 8)), start: p, body: p + hdr, end: p + size });
    p += size;
  }
  return out;
}

export function parseItems(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const meta = children(b, 0, b.length).find(x => x.type === "meta");
  if (!meta) throw new Error("This HEIC file has no item table, so it can't be read.");
  const kids = children(b, meta.body + 4, meta.end), box = t => kids.find(x => x.type === t);
  const iinf = box("iinf"), iloc = box("iloc"), idat = box("idat");
  if (!iinf || !iloc) throw new Error("This HEIC file seems to be damaged.");
  const cstr = p => { let e = p; while (e < b.length && b[e]) e++; return [latin1.decode(b.subarray(p, e)), e + 1]; };
  // item info
  const items = {};
  const iv = b[iinf.body];
  for (const infe of children(b, iinf.body + 4 + (iv ? 4 : 2), iinf.end).filter(x => x.type === "infe")) {
    const v = b[infe.body]; if (v < 2) continue;
    let p = infe.body + 4;
    const id = v === 2 ? dv.getUint16(p) : dv.getUint32(p); p += v === 2 ? 2 : 4;
    p += 2;
    const type = latin1.decode(b.subarray(p, p + 4)); p += 4;
    const [, q] = cstr(p);
    const mime = type === "mime" ? cstr(q)[0] : "";
    items[id] = { id, type, mime, extents: [] };
  }
  // item locations
  const v = b[iloc.body]; let p = iloc.body + 4;
  const os = b[p] >> 4, ls = b[p] & 15, bs = b[p + 1] >> 4, is = v ? b[p + 1] & 15 : 0; p += 2;
  const rd = n => { const r = n === 0 ? 0 : n === 4 ? dv.getUint32(p) : n === 8 ? Number(dv.getBigUint64(p)) : n === 2 ? dv.getUint16(p) : NaN; p += n; return r; };
  const count = v < 2 ? rd(2) : rd(4);
  for (let i = 0; i < count; i++) {
    const id = v < 2 ? rd(2) : rd(4);
    const method = v ? rd(2) & 15 : 0;
    rd(2);
    const base = rd(bs), n = rd(2), it = items[id];
    for (let k = 0; k < n; k++) {
      if (is) rd(is);
      const off = rd(os), len = rd(ls);
      if (!it) continue;
      if (method === 1 && idat) it.extents.push([idat.body + base + off, len]);
      else if (method === 0) it.extents.push([base + off, len]);
      else it.bad = true;
    }
  }
  return Object.values(items).filter(i => i.extents.length && !i.bad && i.extents.every(([o, l]) => o + l <= b.length));
}
const gather = (b, it) => { const out = new Uint8Array(it.extents.reduce((s, e) => s + e[1], 0)); let o = 0; for (const [s, l] of it.extents) { out.set(b.subarray(s, s + l), o); o += l; } return out; };
const scatter = (b, it, data) => { let o = 0; for (const [s, l] of it.extents) { b.set(data.subarray(o, o + l), s); o += l; } };

const EMPTY_TIFF = { II: [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0], MM: [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0] };
const EMPTY_XMP = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');

export async function open(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const items = parseItems(bytes);
  const exif = items.find(i => i.type === "Exif");
  const xmps = items.filter(i => i.type === "mime" && /xmp|rdf\+xml/i.test(i.mime));
  // EXIF item = 4-byte offset to the TIFF header, then (usually "Exif\0\0") and the TIFF data.
  let tiffAt = 0, tiff = null;
  if (exif) {
    const raw = gather(bytes, exif);
    tiffAt = 4 + new DataView(raw.buffer).getUint32(0);
    tiff = raw.subarray(tiffAt);
    if (!/^(II\*\0|MM\0\*)/.test(latin1.decode(tiff.subarray(0, 4)))) tiff = null;
    if (tiff && tiff.length > 65000) throw new Error("This photo's metadata block is too large to rewrite.");
  }
  // A stand-in JPEG with the same metadata, so the photo code can read and rewrite it.
  const seg = (m, body) => { const n = body.length + 2; return [0xff, m, n >> 8, n & 255, ...body]; };
  const parts = [0xff, 0xd8];
  if (tiff) parts.push(...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]));
  for (const x of xmps) parts.push(...seg(0xe1, [...new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0"), ...gather(bytes, x).subarray(0, 60000)]));
  parts.push(0xff, 0xda, 0, 2);
  const stand = new File([new Uint8Array(parts)], file.name, { type: "image/jpeg" });
  const d = await jpeg.analyze(stand);
  URL.revokeObjectURL(d.origUrl);

  // Proof: everything except the metadata items' bytes stays identical.
  const meta = [exif, ...xmps].filter(Boolean).flatMap(i => i.extents).sort((a, b) => a[0] - b[0]);
  const outside = async b => { const keep = []; let p = 0; for (const [s, l] of meta) { keep.push(b.subarray(p, s)); p = Math.max(p, s + l); } keep.push(b.subarray(p)); return sha256(new Uint8Array(await new Blob(keep).arrayBuffer())); };
  const before = await outside(bytes);
  const avif = /avif/.test(latin1.decode(bytes.subarray(8, 12)));

  return Object.assign(d, {
    file, type: "heic", kind: "document", ext: avif ? "avif" : /\.heif$/i.test(file.name) ? "heif" : "heic", noun: "photo",
    summary: `${avif ? "AVIF" : "HEIC"} photo`, origUrl: URL.createObjectURL(file),
    story: after => jpeg.story(d, after),
    async build() {
      const out = bytes.slice();
      if (tiff) {
        const segs = readSegments(await jpeg.build(d).arrayBuffer());
        const ex = segs.find(s => s.kind === "exif");
        const nt = ex ? ex.data.subarray(6) : new Uint8Array(EMPTY_TIFF[latin1.decode(tiff.subarray(0, 2))]);
        if (nt.length > tiff.length) throw new Error("Couldn't fit the rewritten metadata back into the photo.");
        const raw = gather(out, exif); raw.fill(0, tiffAt); raw.set(nt, tiffAt); scatter(out, exif, raw);
      }
      if (jpeg.choiceOf(d, "xmp") === "remove") for (const x of xmps) {
        const raw = gather(out, x);
        if (raw.length >= EMPTY_XMP.length) { raw.fill(0x20); raw.set(EMPTY_XMP); } else raw.fill(0x20);
        scatter(out, x, raw);
      }
      return new Blob([out], { type: file.type || "image/heic" });
    },
    async verify(blob) {
      const b = new Uint8Array(await blob.arrayBuffer()), after = await outside(b);
      return { ok: after === before && b.length === bytes.length,
        html: `The picture data is identical and the file is exactly the same size. Only the metadata bytes were rewritten.<code>everything except metadata, sha-256 &nbsp;${short(before)} = ${short(after)}</code>` };
    },
  });
}
