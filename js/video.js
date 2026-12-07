// MP4 / MOV: metadata lives in "boxes" inside the moov box. Removed boxes are renamed to "free"
// (ignored by players) and timestamps are zeroed in place, so the file keeps exactly the same
// size and layout and the video data (mdat) is never touched.
import { sha256, short, latin1 } from "./files.js";
import { revealingName, approx } from "./analyze.js";

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "udta", "edts", "dinf", "stbl"]);
const META_KEYS = {
  "com.apple.quicktime.location.ISO6709": "gps", "com.android.capture.location": "gps",
  "com.apple.quicktime.make": "camera", "com.apple.quicktime.model": "camera", "com.apple.quicktime.software": "software",
  "com.apple.quicktime.creationdate": "datetime", "com.apple.quicktime.author": "owner", "com.apple.quicktime.title": "description",
  "com.apple.quicktime.description": "description", "com.apple.quicktime.comment": "description", "com.apple.quicktime.content.identifier": "serial",
};
const UDTA = { "©xyz": "gps", "loci": "gps", "©mak": "camera", "©mod": "camera", "©swr": "software", "©day": "datetime", "©aut": "owner", "©ART": "owner", "auth": "owner", "©nam": "description", "©cmt": "description", "©des": "description", "XMP_": "xmp" };
const XMP_UUID = "be7acfcb97a942e89c71999491e3afac";

function boxes(b, start, end, path, out) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p), hdr = 8;
    const type = latin1.decode(b.subarray(p + 4, p + 8));
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    const box = { type, start: p, end: p + size, body: p + hdr, path };
    out.push(box);
    if (CONTAINERS.has(type)) boxes(b, p + hdr, p + size, path + "/" + type, out);
    else if (type === "meta") {
      // ISO meta boxes have a 4-byte version/flags header; QuickTime ones don't.
      const full = dv.getUint32(p + hdr) === 0;
      boxes(b, p + hdr + (full ? 4 : 0), p + size, path + "/meta", out);
    } else if (type === "ilst") boxes(b, p + hdr, p + size, path + "/ilst", out);
    p += size;
  }
  return out;
}
function dataPayload(b, box) { // first "data" child of an ilst item
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = box.body; p + 16 <= box.end;) {
    const size = dv.getUint32(p);
    if (latin1.decode(b.subarray(p + 4, p + 8)) === "data") return { start: p + 16, end: p + size };
    if (size < 8) break; p += size;
  }
  return null;
}
const utf8 = new TextDecoder();
function parseISO6709(s) { const m = /([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(s || ""); return m ? { lat: +m[1], lon: +m[2], m } : null; }

export async function open(file) {
  if (file.size > 1.5e9) throw new Error("This video is too large to process in the browser (over 1.5 GB).");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(bytes.buffer);
  const all = boxes(bytes, 0, bytes.length, "", []);
  const found = {}; // id -> [{box, value, kind}]
  const put = (id, f) => (found[id] ||= []).push(f);
  // QuickTime keys + ilst
  for (const meta of all.filter(x => x.type === "meta")) {
    const keysBox = all.find(x => x.type === "keys" && x.start > meta.start && x.end <= meta.end);
    const keys = [];
    if (keysBox) {
      let p = keysBox.body + 8; const n = dv.getUint32(keysBox.body + 4);
      for (let i = 0; i < n && p + 8 <= keysBox.end; i++) { const sz = dv.getUint32(p); keys.push(latin1.decode(bytes.subarray(p + 8, p + sz))); p += sz; }
    }
    for (const item of all.filter(x => x.path.endsWith("/ilst") && x.start > meta.start && x.end <= meta.end)) {
      const key = keysBox ? keys[dv.getUint32(item.start + 4) - 1] : item.type;
      const pl = dataPayload(bytes, item); const v = pl ? utf8.decode(bytes.subarray(pl.start, pl.end)) : "";
      const id = keysBox ? (META_KEYS[key] || (/location/.test(key) ? "gps" : "otherapp")) : (UDTA[item.type] || "otherapp");
      put(id, { box: item, value: v, key, payload: pl });
    }
  }
  for (const x of all.filter(x => x.path.endsWith("/udta") && UDTA[x.type])) {
    let v = "";
    if (x.type.startsWith("©")) { const len = dv.getUint16(x.body); v = utf8.decode(bytes.subarray(x.body + 4, x.body + 4 + len)); }
    put(UDTA[x.type], { box: x, value: v, payload: x.type.startsWith("©") ? { start: x.body + 4, end: x.body + 4 + dv.getUint16(x.body) } : null });
  }
  for (const x of all.filter(x => x.type === "uuid" && [...bytes.subarray(x.body, x.body + 16)].map(c => c.toString(16).padStart(2, "0")).join("") === XMP_UUID)) put("xmp", { box: x, value: "" });
  // creation / modification times in mvhd, tkhd, mdhd
  const stamps = all.filter(x => ["mvhd", "tkhd", "mdhd"].includes(x.type));
  const mac = s => new Date((s - 2082844800) * 1000);
  let recorded = null;
  for (const s of stamps) { const v1 = bytes[s.body] === 1, t = v1 ? Number(dv.getBigUint64(s.body + 4)) : dv.getUint32(s.body + 4); if (t && !recorded) recorded = mac(t); }

  const vals = id => (found[id] || []).map(f => f.value).filter(Boolean);
  const gpsV = vals("gps")[0], gps = parseISO6709(gpsV);
  const items = [];
  const add = (id, o) => items.push({ id, def: "remove", modes: ["remove", "keep"], risk: "mid", ...o });
  if (found.gps) add("gps", { group: "Location", label: "GPS position", risk: "high", level: "location", levelReduced: "area", modes: gps ? ["remove", "approx", "keep"] : ["remove", "keep"],
    text: { v: gps ? `${gps.lat.toFixed(5)}, ${gps.lon.toFixed(5)}` : "Present", link: gps && `https://www.openstreetmap.org/?mlat=${gps.lat}&mlon=${gps.lon}#map=16/${gps.lat}/${gps.lon}`,
      n: "Where the video was recorded. If filmed at home, this is your address.", risk: true, modeNote: { approx: "Rounded to about 10 km from the real spot." } },
    says: m => m === "approx" && gps ? `roughly where it was recorded (around ${approx(gps.lat)}, ${approx(gps.lon)})` : `exactly where it was recorded${gps ? ` (${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)})` : ""}` });
  if (found.camera) add("camera", { group: "Device", label: "Camera", level: "device", text: { v: [...new Set(vals("camera"))].join(" · ") }, says: `the device (${[...new Set(vals("camera"))].join(" ")})` });
  if (found.software) add("software", { group: "Device", label: "Software", level: "device", text: { v: vals("software").join(" · ") }, says: `the software (${vals("software")[0]})` });
  if (found.serial) add("serial", { group: "Device", label: "Content ID", level: "device", text: { v: vals("serial")[0], n: "Links this video to the matching Live Photo or other clips from the same capture." }, says: "an ID that links it to related photos" });
  if (found.owner) add("owner", { group: "Personal", label: "Author", level: "person", text: { v: vals("owner").join(" · ") }, says: `a name (“${vals("owner")[0]}”)` });
  if (found.description) add("description", { group: "Personal", label: "Title / comment", level: "device", text: { v: vals("description").join(" · ").slice(0, 160) }, says: "a title or comment" });
  if (found.xmp) add("xmp", { group: "Personal", label: "XMP data", level: "device", text: { v: "Present", n: "Added by editing apps. Can include names, places and edit history." }, says: "extra metadata (XMP)" });
  if (found.otherapp) add("otherapp", { group: "Personal", label: "Other metadata", level: "device", text: { v: (found.otherapp.map(f => f.key || f.box.type)).join(", ").slice(0, 160) }, says: "other app metadata" });
  if (found.datetime) add("datetime", { group: "Time", label: "Date recorded", def: "keep", level: "time", text: { v: vals("datetime")[0] }, says: `when it was recorded (${vals("datetime")[0]})` });
  if (recorded) add("timestamps", { group: "Time", label: "Internal timestamps", def: "keep", level: "time", text: { v: recorded.toISOString().replace("T", " ").slice(0, 16) + " UTC", n: "Every video stores when it was created in its header. Removing sets them to zero." }, says: "when it was created (internal timestamps)" });

  const mdat = all.filter(x => x.type === "mdat");
  const mediaHash = async b => sha256(new Uint8Array(await new Blob(mdat.map(m => b.subarray(m.body, m.end))).arrayBuffer()));
  const before = await mediaHash(bytes);
  return {
    type: "video", kind: "video", ext: /\.mov$/i.test(file.name) ? "mov" : "mp4", noun: "video", file, items, facts: { serials: [] },
    origUrl: URL.createObjectURL(file), nameReveals: revealingName(file.name), rename: revealingName(file.name),
    summary: `${/\.mov$/i.test(file.name) ? "QuickTime" : "MP4"} video`,
    async build() {
      const out = bytes.slice();
      const odv = new DataView(out.buffer);
      for (const it of items) {
        if (it.choice === "keep") continue;
        if (it.id === "timestamps") { for (const s of stamps) { const v1 = out[s.body] === 1; out.fill(0, s.body + 4, s.body + 4 + (v1 ? 16 : 8)); } continue; }
        for (const f of found[it.id] || []) {
          if (it.id === "gps" && it.choice === "approx" && f.payload) {
            const s = latin1.decode(out.subarray(f.payload.start, f.payload.end)), g = parseISO6709(s);
            if (g) {
              const fmt = (v, orig) => { const [i, d = ""] = orig.replace(/^[+-]/, "").split("."); const r = approx(v); const t = Math.abs(r).toFixed(d.length).padStart(i.length + (d.length ? d.length + 1 : 0), "0"); return (r < 0 ? "-" : "+") + t; };
              const ns = s.replace(g.m[0], fmt(g.lat, g.m[1]) + fmt(g.lon, g.m[2]));
              if (ns.length === s.length) { for (let i = 0; i < ns.length; i++) out[f.payload.start + i] = ns.charCodeAt(i); continue; }
            }
          }
          out.set([0x66, 0x72, 0x65, 0x65], f.box.start + 4); // "free"
          if (f.payload) out.fill(0, f.payload.start, f.payload.end);
        }
      }
      return new Blob([out], { type: file.type || "video/mp4" });
    },
    async verify(blob) {
      const b = new Uint8Array(await blob.arrayBuffer());
      const after = await mediaHash(b);
      return { ok: after === before && b.length === bytes.length, a: before, b: after,
        html: `The video and audio data is identical, and the file is exactly the same size. Only metadata was blanked out.<code>media data sha-256 &nbsp;${short(before)} = ${short(after)}</code>` };
    },
  };
}
