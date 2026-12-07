// Reads a JPEG's metadata and writes a copy without the parts the user removes.
// The compressed picture data (everything that is not metadata) is copied byte for byte.

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const SUB_IFDS = { 0x8769: "exif", 0x8825: "gps", 0xa005: "interop" };
const ascii = new TextDecoder("latin1");

export function readSegments(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error("This doesn't look like a JPEG file.");
  const segs = [];
  let p = 2;
  while (p < b.length) {
    if (b[p] !== 0xff) throw new Error("This JPEG file seems to be damaged.");
    while (b[p + 1] === 0xff) p++; // fill bytes
    const marker = b[p + 1];
    if (marker === 0xda) { segs.push({ marker, raw: b.subarray(p) }); break; } // scan data to the end
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { segs.push({ marker, raw: b.subarray(p, p + 2) }); p += 2; continue; }
    const len = (b[p + 2] << 8) | b[p + 3];
    const raw = b.subarray(p, p + 2 + len);
    segs.push({ marker, raw, data: raw.subarray(4), kind: kindOf(marker, raw.subarray(4)) });
    p += 2 + len;
  }
  return segs;
}

function startsWith(data, s) { return ascii.decode(data.subarray(0, s.length)) === s; }
function kindOf(marker, d) {
  if (marker === 0xe1 && startsWith(d, "Exif\0")) return "exif";
  if (marker === 0xe1 && startsWith(d, "http://ns.adobe.com/xap/1.0/")) return "xmp";
  if (marker === 0xe1 && startsWith(d, "http://ns.adobe.com/xmp/extension/")) return "xmp";
  if (marker === 0xed) return "iptc";
  if (marker === 0xfe) return "comment";
  if (marker === 0xe0 && (startsWith(d, "JFIF") || startsWith(d, "JFXX"))) return "keep";
  if (marker === 0xe2 && startsWith(d, "ICC_PROFILE")) return "keep"; // colour profile: needed to show colours right
  if (marker === 0xee && startsWith(d, "Adobe")) return "keep";      // needed to decode some JPEGs
  if (marker >= 0xe0 && marker <= 0xef) return "otherapp";
  return "image"; // tables, frame header etc.: part of the picture itself
}

// ---------- EXIF (TIFF structure) ----------
export function parseExif(seg) {
  const t = seg.data.subarray(6);
  const dv = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const le = t[0] === 0x49;
  const u16 = o => dv.getUint16(o, le), u32 = o => dv.getUint32(o, le);
  const seen = new Set();
  function ifd(off, name) {
    if (!off || off + 2 > t.length || seen.has(off)) return null;
    seen.add(off);
    const n = u16(off), entries = [], subs = {};
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > t.length) break;
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4), size = (TYPE_SIZE[type] || 1) * count;
      if (SUB_IFDS[tag]) { const s = ifd(u32(e + 8), SUB_IFDS[tag]); if (s) subs[tag] = s; continue; }
      const vo = size <= 4 ? e + 8 : u32(e + 8);
      if (vo + size > t.length) continue; // broken entry: skip it
      entries.push({ tag, type, count, raw: t.slice(vo, vo + size), ifd: name });
    }
    return { name, entries, subs, next: off + 2 + n * 12 + 4 <= t.length ? u32(off + 2 + n * 12) : 0 };
  }
  const ifd0 = ifd(u32(4), "0");
  const ifd1 = ifd0 && ifd(ifd0.next, "1");
  let thumb = null;
  if (ifd1) {
    const o = ifd1.entries.find(e => e.tag === 0x201), l = ifd1.entries.find(e => e.tag === 0x202);
    if (o && l) { const off = num(o, le), len = num(l, le); if (off + len <= t.length) thumb = t.slice(off, off + len); }
  }
  return { le, ifd0, ifd1, thumb };
}

export function allEntries(ifd) {
  if (!ifd) return [];
  return [...ifd.entries, ...Object.values(ifd.subs).flatMap(allEntries)];
}

export function value(e, le) {
  const dv = new DataView(e.raw.buffer, e.raw.byteOffset, e.raw.byteLength), out = [];
  const n = e.count;
  switch (e.type) {
    case 2: return ascii.decode(e.raw).replace(/\0+$/, "").trim();
    case 1: case 7: return e.raw;
    case 3: for (let i = 0; i < n; i++) out.push(dv.getUint16(i * 2, le)); break;
    case 8: for (let i = 0; i < n; i++) out.push(dv.getInt16(i * 2, le)); break;
    case 4: for (let i = 0; i < n; i++) out.push(dv.getUint32(i * 4, le)); break;
    case 9: for (let i = 0; i < n; i++) out.push(dv.getInt32(i * 4, le)); break;
    case 5: for (let i = 0; i < n; i++) { const d = dv.getUint32(i * 8 + 4, le); out.push(d ? dv.getUint32(i * 8, le) / d : 0); } break;
    case 10: for (let i = 0; i < n; i++) { const d = dv.getInt32(i * 8 + 4, le); out.push(d ? dv.getInt32(i * 8, le) / d : 0); } break;
    default: return e.raw;
  }
  return n === 1 ? out[0] : out;
}
const num = (e, le) => { const v = value(e, le); return Array.isArray(v) ? v[0] : v; };

// Rebuilds the EXIF block. keep(entry) returns true (keep), false (drop) or {raw, count, type} (replace the value).
export function writeExif(ex, keep, keepThumb) {
  const { le } = ex, bytes = [];
  const w16 = (o, v) => { if (le) { bytes[o] = v & 255; bytes[o + 1] = v >> 8 & 255; } else { bytes[o] = v >> 8 & 255; bytes[o + 1] = v & 255; } };
  const w32 = (o, v) => { if (le) for (let i = 0; i < 4; i++) bytes[o + i] = v >>> (8 * i) & 255; else for (let i = 0; i < 4; i++) bytes[o + i] = v >>> (8 * (3 - i)) & 255; };
  const filter = ifd => {
    if (!ifd) return null;
    const subs = {};
    for (const [tag, s] of Object.entries(ifd.subs)) { const f = filter(s); if (f) subs[tag] = f; }
    const entries = [];
    for (const e of ifd.entries) { const k = keep(e); if (k === true) entries.push(e); else if (k) entries.push({ ...e, ...k }); }
    return entries.length || Object.keys(subs).length ? { entries, subs } : null;
  };
  function put(ifd, extra = []) {
    const list = [...ifd.entries.map(e => ({ ...e })), ...Object.keys(ifd.subs).map(t => ({ tag: +t, type: 4, count: 1, raw: new Uint8Array(4), sub: ifd.subs[t] })), ...extra]
      .sort((a, b) => a.tag - b.tag);
    const off = bytes.length;
    for (let i = 0; i < 2 + list.length * 12 + 4; i++) bytes.push(0);
    w16(off, list.length);
    list.forEach((e, i) => {
      const at = off + 2 + i * 12;
      w16(at, e.tag); w16(at + 2, e.type); w32(at + 4, e.count);
      if (e.raw.length <= 4) e.raw.forEach((v, k) => bytes[at + 8 + k] = v);
      else { if (bytes.length & 1) bytes.push(0); w32(at + 8, bytes.length); for (const v of e.raw) bytes.push(v); }
      e.at = at + 8;
    });
    for (const e of list) if (e.sub) w32(e.at, put(e.sub).off);
    return { off, list };
  }
  const i0 = filter(ex.ifd0);
  const thumbOk = keepThumb && ex.ifd1 && ex.thumb;
  if (!i0 && !thumbOk) return null;
  bytes.push(...(le ? [0x49, 0x49, 0x2a, 0] : [0x4d, 0x4d, 0, 0x2a]), 0, 0, 0, 8);
  const r0 = put(i0 || { entries: [], subs: {} });
  if (thumbOk) {
    const r1 = put({ entries: ex.ifd1.entries.filter(e => e.tag !== 0x201 && e.tag !== 0x202), subs: {} },
      [{ tag: 0x201, type: 4, count: 1, raw: new Uint8Array(4) }, { tag: 0x202, type: 4, count: 1, raw: new Uint8Array(4) }]);
    w32(r0.off + 2 + r0.list.length * 12, r1.off);
    const lenEntry = r1.list.find(e => e.tag === 0x202), offEntry = r1.list.find(e => e.tag === 0x201);
    w32(offEntry.at, bytes.length); w32(lenEntry.at, ex.thumb.length);
    for (const v of ex.thumb) bytes.push(v);
  }
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...bytes], len = body.length + 2;
  if (len > 0xffff) throw new Error("Metadata block too large to rewrite.");
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 255, ...body]);
}

// Builds the cleaned file. remove(kind) says whether a whole block type is removed.
export function buildClean(segs, ex, keepEntry, keepThumb, removeKind) {
  const parts = [new Uint8Array([0xff, 0xd8])];
  for (const s of segs) {
    if (s.kind === "exif" && ex) { const n = writeExif(ex, keepEntry, keepThumb); if (n) parts.push(n); continue; }
    if (["xmp", "iptc", "comment", "otherapp"].includes(s.kind) && removeKind(s.kind)) continue;
    parts.push(s.raw);
  }
  return new Blob(parts, { type: "image/jpeg" });
}

// Fingerprint of just the picture data (every segment that is not metadata).
export async function imageFingerprint(segs) {
  const parts = segs.filter(s => !s.kind || s.kind === "image").map(s => s.raw);
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", all));
  return [...h].map(x => x.toString(16).padStart(2, "0")).join("");
}

// Helpers to build replacement values in the file's byte order.
export function rationals(nums, le, den = 1000000) {
  const b = new Uint8Array(nums.length * 8), dv = new DataView(b.buffer);
  nums.forEach((n, i) => { dv.setUint32(i * 8, Math.round(n * den), le); dv.setUint32(i * 8 + 4, den, le); });
  return { raw: b, count: nums.length, type: 5 };
}
export function asciiValue(s) { const b = new Uint8Array(s.length + 1); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return { raw: b, count: b.length, type: 2 }; }
