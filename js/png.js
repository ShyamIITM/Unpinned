// PNG: metadata lives in separate "chunks". Image data (IDAT) is copied untouched.
import { parseExif, allEntries, value } from "./jpeg.js";
import { sha256, short, latin1 } from "./files.js";
import { revealingName, kb } from "./analyze.js";

const META = ["tEXt", "zTXt", "iTXt", "eXIf", "tIME"];

function chunks(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
  let p = 8;
  while (p + 8 <= b.length) {
    const len = dv.getUint32(p), type = latin1.decode(b.subarray(p + 4, p + 8));
    out.push({ type, raw: b.subarray(p, p + 12 + len), data: b.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function textOf(c) {
  const d = c.data, z = d.indexOf(0), key = latin1.decode(d.subarray(0, z));
  if (c.type === "tEXt") return { key, text: latin1.decode(d.subarray(z + 1)) };
  if (c.type === "zTXt") { try { return { key, text: latin1.decode(await inflate(d.subarray(z + 2))) }; } catch { return { key, text: "" }; } }
  // iTXt: keyword\0 flag method lang\0 tkey\0 text
  const flag = d[z + 1]; let p = z + 3;
  p = d.indexOf(0, p) + 1; p = d.indexOf(0, p) + 1;
  const body = d.subarray(p);
  let text = "";
  try { text = new TextDecoder().decode(flag ? await inflate(body) : body); } catch {}
  return { key, text };
}

const KEYMAP = [
  [/^(Author|Artist|Copyright)$/i, "owner"], [/^Software$/i, "software"], [/^(Creation Time|Date)$/i, "datetime"],
  [/^XML:com\.adobe\.xmp$/i, "xmp"], [/^(Title|Description|Comment|Disclaimer|Warning|Source)$/i, "description"],
];

export async function open(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const list = chunks(bytes), groups = {};
  const add = (id, c, extra) => { (groups[id] ||= { chunks: [], texts: [] }).chunks.push(c); if (extra) groups[id].texts.push(extra); };
  for (const c of list) {
    if (c.type === "tIME") add("modified", c);
    else if (c.type === "eXIf") add("exif", c);
    else if (["tEXt", "zTXt", "iTXt"].includes(c.type)) {
      const t = await textOf(c);
      add((KEYMAP.find(([re]) => re.test(t.key)) || [0, "otherapp"])[1], c, t);
    }
  }
  // what the EXIF chunk holds
  let exifGps = false, exifCam = "";
  if (groups.exif) {
    try {
      const fake = { data: new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0, ...groups.exif.chunks[0].data]) };
      const ex = parseExif(fake), es = allEntries(ex.ifd0);
      exifGps = es.some(e => e.ifd === "gps" && (e.tag === 2 || e.tag === 4));
      exifCam = [0x10f, 0x110].map(t => es.find(e => e.tag === t)).filter(Boolean).map(e => value(e, ex.le)).join(" ");
    } catch {}
  }
  const xmpText = groups.xmp?.texts.map(t => t.text).join(" ") || "";
  const first = id => groups[id]?.texts[0]?.text?.slice(0, 160) || "";
  const DEF = {
    exif: { group: exifGps ? "Location" : "Device", label: "EXIF data", risk: exifGps ? "high" : "mid", level: exifGps ? "location" : "device",
      v: [exifGps && "Includes a GPS position", exifCam].filter(Boolean).join(" · ") || kb(groups.exif?.chunks[0].data.length || 0),
      n: "Camera-style metadata, the same kind phones put in photos.", says: exifGps ? "the GPS position where it was made" : exifCam ? `the device (${exifCam})` : "camera metadata" },
    owner: { group: "Personal", label: "Name / copyright", risk: "mid", level: "person", v: first("owner"), says: `a name (“${first("owner")}”)` },
    description: { group: "Personal", label: "Description", risk: "mid", level: "person", v: first("description"), says: "a written description" },
    xmp: { group: "Personal", label: "XMP data", risk: "mid", level: /GPS|Latitude/i.test(xmpText) ? "location" : "device",
      v: /UserComment>([^<]*)</.exec(xmpText)?.[1] || kb(xmpText.length), n: "Added by the system or editing apps. Can include the screen size, device or edit history.", says: "extra system data (XMP)" },
    otherapp: { group: "Personal", label: "Other text", risk: "mid", level: "device", v: groups.otherapp?.texts.map(t => `${t.key}: ${t.text.slice(0, 60)}`).join(" · "), says: "extra text written by an app" },
    software: { group: "Device", label: "Software", risk: "mid", level: "device", v: first("software"), says: `the software used (${first("software")})` },
    datetime: { group: "Time", label: "Created", risk: "mid", level: "time", def: "keep", v: first("datetime"), says: `when it was made (${first("datetime")})` },
    modified: { group: "Time", label: "Last modified", risk: "mid", level: "time", def: "keep", v: tIME(groups.modified?.chunks[0]), says: "when it was last saved" },
  };
  const order = ["exif", "owner", "description", "xmp", "otherapp", "software", "datetime", "modified"];
  const items = order.filter(id => groups[id]).map(id => {
    const d = DEF[id];
    return { id, group: d.group, label: d.label, risk: d.risk, def: d.def || "remove", modes: ["remove", "keep"], level: d.level, says: d.says,
      chunks: groups[id].chunks, text: { v: d.v || "", n: d.n } };
  });
  const imageHash = await sha256(concat(list.filter(c => !META.includes(c.type)).map(c => c.raw)));
  const doc = {
    type: "png", kind: "image", ext: "png", noun: "image", file, items, origUrl: URL.createObjectURL(file),
    nameReveals: revealingName(file.name), rename: revealingName(file.name), imageHash, facts: { serials: [] },
    async build() {
      const drop = new Set(items.filter(i => i.choice === "remove").flatMap(i => i.chunks));
      return new Blob([bytes.subarray(0, 8), ...list.filter(c => !drop.has(c)).map(c => c.raw)], { type: "image/png" });
    },
    async verify(blob) {
      const b = new Uint8Array(await blob.arrayBuffer());
      return { ok: (await sha256(concat(chunks(b).filter(c => !META.includes(c.type)).map(c => c.raw)))) === imageHash };
    },
  };
  return doc;
}

function tIME(c) {
  if (!c) return "";
  const d = c.data, y = (d[0] << 8) | d[1];
  return `${y}-${String(d[2]).padStart(2, "0")}-${String(d[3]).padStart(2, "0")} ${String(d[4]).padStart(2, "0")}:${String(d[5]).padStart(2, "0")}`;
}
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
