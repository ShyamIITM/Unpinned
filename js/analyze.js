import { readSegments, parseExif, allEntries, value, buildClean, imageFingerprint, rationals, asciiValue } from "./jpeg.js";
import { nearestPlace } from "./geo.js";

// Each item the user sees groups one or more raw metadata entries.
// modes: the choices offered. def: the default choice.
export const ITEMS = [
  { id: "gps", group: "Location", label: "GPS position", risk: "high", modes: ["remove", "approx", "keep"], def: "remove" },
  { id: "altitude", group: "Location", label: "Altitude", risk: "high", def: "remove" },
  { id: "direction", group: "Location", label: "Direction", risk: "high", def: "remove", note: "Which way the camera was facing." },
  { id: "gpstime", group: "Location", label: "GPS time", risk: "high", def: "remove" },
  { id: "gpsother", group: "Location", label: "Other GPS data", risk: "high", def: "remove" },
  { id: "camera", group: "Device", label: "Camera", risk: "mid", def: "remove", note: "Tells people which phone or camera you own." },
  { id: "lens", group: "Device", label: "Lens", risk: "mid", def: "remove" },
  { id: "serial", group: "Device", label: "Serial numbers", risk: "mid", def: "remove", note: "Unique to one device. Can link this photo to others from the same phone." },
  { id: "software", group: "Device", label: "Software", risk: "mid", def: "remove" },
  { id: "makernote", group: "Device", label: "Maker data", risk: "mid", def: "remove", note: "Hidden manufacturer data. Can contain serial numbers and settings." },
  { id: "owner", group: "Personal", label: "Name / copyright", risk: "mid", def: "remove", note: "A name stored in the file." },
  { id: "description", group: "Personal", label: "Description", risk: "mid", def: "remove" },
  { id: "xmp", group: "Personal", label: "XMP data", risk: "mid", def: "remove", note: "Added by editing apps. Can contain location, editing history or names." },
  { id: "iptc", group: "Personal", label: "IPTC data", risk: "mid", def: "remove", note: "Captions, keywords, names and places added by some apps." },
  { id: "comment", group: "Personal", label: "Comment", risk: "mid", def: "remove" },
  { id: "otherapp", group: "Personal", label: "Other app data", risk: "mid", def: "remove", note: "Extra data written by an app or camera." },
  { id: "datetime", group: "Time", label: "Taken", risk: "mid", modes: ["remove", "date", "keep"], def: "keep", note: "Shows when you were at this place." },
  { id: "thumbnail", group: "Image", label: "Preview image", risk: "mid", def: "remove", note: "A small copy of the photo. If you cropped or edited it, this may still show the original." },
  { id: "orientation", group: "Image", label: "Orientation", risk: "low", def: "keep", note: "Removing this may show the photo sideways." },
  { id: "settings", group: "Image", label: "Camera settings", risk: "low", def: "keep" },
  { id: "technical", group: "Image", label: "Technical", risk: "low", def: "keep" },
];
export const MODE_LABEL = { remove: "Remove", keep: "Keep", approx: "Approximate", date: "Date only", accept: "Accept all" };

export const PRESETS = {
  recommended: { label: "Recommended", choose: it => it.def },
  public: { label: "Posting publicly", choose: it => it.id === "datetime" ? "date" : it.risk === "low" ? "keep" : "remove" },
  selling: { label: "Selling something online", choose: it => ["orientation", "technical"].includes(it.id) ? "keep" : "remove" },
  family: { label: "Sending to family", choose: it => it.id === "gps" ? "approx" : ["serial", "makernote", "thumbnail", "gpsother", "altitude", "direction", "gpstime"].includes(it.id) ? "remove" : "keep" },
  everything: { label: "Remove everything (keeps rotation)", choose: it => it.id === "orientation" ? "keep" : "remove" },
  custom: { label: "Custom", choose: it => loadCustom()[it.id] || it.def },
};
export function loadCustom() { try { return JSON.parse(localStorage.getItem("unpinned.custom") || "{}"); } catch { return {}; } }
export function saveCustom(items) {
  const c = loadCustom(); for (const i of items) c[i.id] = i.choice;
  try { localStorage.setItem("unpinned.custom", JSON.stringify(c)); localStorage.setItem("unpinned.preset", "custom"); } catch {}
}
export function savedPreset() { try { return localStorage.getItem("unpinned.preset") || "recommended"; } catch { return "recommended"; } }
export function rememberPreset(p) { try { localStorage.setItem("unpinned.preset", p); } catch {} }
export function applyPreset(doc, p) {
  doc.preset = p;
  for (const it of doc.items) {
    let c = PRESETS[p].choose(it);
    if (c === "remove" && !it.modes.includes("remove") && it.modes.includes("accept")) c = "accept";
    if (c === "approx" && !it.modes.includes("approx")) c = "remove";
    if (!it.modes.includes(c)) c = it.modes.includes(it.def) ? it.def : it.modes[0];
    it.choice = c;
  }
}

export function classify(e) {
  const t = e.tag;
  if (e.ifd === "gps") return [1, 2, 3, 4].includes(t) ? "gps" : [5, 6].includes(t) ? "altitude" : [0x10, 0x11, 0x17, 0x18].includes(t) ? "direction" : [7, 0x1d].includes(t) ? "gpstime" : "gpsother";
  if (e.ifd === "interop") return "technical";
  if (t === 0x927c) return "makernote";
  if (t === 0x10f || t === 0x110) return "camera";
  if (t === 0xa433 || t === 0xa434 || t === 0xa432) return "lens";
  if (t === 0xa431 || t === 0xa435 || t === 0xa420) return "serial";
  if (t === 0xa430 || t === 0x13b || t === 0x8298) return "owner";
  if (t === 0x131 || t === 0x13c) return "software";
  if ([0x9003, 0x9004, 0x132, 0x9010, 0x9011, 0x9012, 0x9290, 0x9291, 0x9292].includes(t)) return "datetime";
  if (t === 0x112) return "orientation";
  if (t === 0x10e || t === 0x9286 || (t >= 0x9c9b && t <= 0x9c9f)) return "description";
  if (e.ifd === "exif") return "settings";
  return "technical";
}

// ---------- reading ----------
export async function analyze(file) {
  const buf = await file.arrayBuffer();
  const segs = readSegments(buf);
  const exSeg = segs.find(s => s.kind === "exif");
  const ex = exSeg ? parseExif(exSeg) : null;
  const le = ex?.le;
  const byItem = {};
  for (const e of ex ? allEntries(ex.ifd0) : []) (byItem[classify(e)] ||= { entries: [] }).entries.push(e);
  if (ex?.ifd1 && ex.thumb) byItem.thumbnail = { entries: ex.ifd1.entries, thumb: ex.thumb };
  for (const s of segs) if (["xmp", "iptc", "comment", "otherapp"].includes(s.kind)) (byItem[s.kind] ||= { segs: [] }).segs.push(s);
  const items = ITEMS.filter(i => byItem[i.id]).map(i => ({ ...i, modes: i.modes || ["remove", "keep"], ...byItem[i.id] }));
  const doc = { file, segs, ex, le, items, origUrl: URL.createObjectURL(file), rename: revealingName(file.name) };
  // facts used by the summary
  const g = id => items.find(i => i.id === id);
  const gps = g("gps");
  if (gps) {
    const lat = dms(get(gps, 2, le), get(gps, 1, le)), lon = dms(get(gps, 4, le), get(gps, 3, le));
    if (lat != null && lon != null && !(lat === 0 && lon === 0)) { doc.lat = lat; doc.lon = lon; doc.place = await nearestPlace(lat, lon); }
  }
  for (const it of items) it.text = describe(it, doc);
  doc.facts = {
    when: g("datetime") && (get(g("datetime"), 0x9003, le) || get(g("datetime"), 0x132, le)),
    camera: g("camera") && [get(g("camera"), 0x10f, le), get(g("camera"), 0x110, le)].filter(Boolean),
    owner: g("owner") && [get(g("owner"), 0x13b, le), get(g("owner"), 0xa430, le)].filter(Boolean)[0],
    serials: g("serial") ? [0xa431, 0xa435].map(t => get(g("serial"), t, le)).filter(v => typeof v === "string" && v) : [],
    lens: g("lens") && (get(g("lens"), 0xa434, le) || ""), software: g("software") && get(g("software"), 0x131, le),
  };
  doc.imageHash = await imageFingerprint(segs);
  return doc;
}

const get = (it, tag, le) => { const e = it.entries?.find(x => x.tag === tag); return e ? value(e, le) : undefined; };
function dms(v, ref) { if (!Array.isArray(v)) return null; const d = v[0] + (v[1] || 0) / 60 + (v[2] || 0) / 3600; return ref === "S" || ref === "W" ? -d : d; }
export const kb = n => n < 1024 ? n + " bytes" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(2) + " MB";
function compass(deg) { return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8]; }
function parseDate(s) { const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s || ""); return m && { d: new Date(Date.UTC(+m[1], m[2] - 1, +m[3])), h: +m[4], mi: +m[5], s: +m[6], ymd: `${m[1]}:${m[2]}:${m[3]}` }; }
const longDate = p => p.d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const clock = p => `${(p.h % 12) || 12}:${String(p.mi).padStart(2, "0")} ${p.h < 12 ? "am" : "pm"}`;
export function revealingName(n) { return /(19|20)\d\d[-_.]?[01]\d[-_.]?[0-3]\d/.test(n) || /^(IMG|DSC|PXL|VID|DCIM|Screenshot)/i.test(n); }
const fmtLL = (lat, lon, dp = 5) => `${Math.abs(lat).toFixed(dp)}° ${lat < 0 ? "S" : "N"}, ${Math.abs(lon).toFixed(dp)}° ${lon < 0 ? "W" : "E"}`;
export const approx = v => Math.round(v * 10) / 10; // about 11 km

function describe(it, doc) {
  const le = doc.le, str = tags => tags.map(t => get(it, t, le)).filter(v => typeof v === "string" && v).join(" · ");
  const n = it.entries?.length || 0, fields = n === 1 ? "1 field" : n + " fields";
  switch (it.id) {
    case "gps": {
      if (doc.lat == null) return { v: fields };
      return { v: fmtLL(doc.lat, doc.lon), place: doc.place ? `Near ${doc.place.name}, ${doc.place.country}.` : "",
        link: `https://www.openstreetmap.org/?mlat=${doc.lat}&mlon=${doc.lon}#map=16/${doc.lat}/${doc.lon}`,
        n: "Points to an exact spot. If taken at home, this is your address.", risk: true,
        modeNote: { approx: `Rounded to ${fmtLL(approx(doc.lat), approx(doc.lon), 1)}, about 10 km away from the real spot.` } };
    }
    case "altitude": { const a = get(it, 6, le); return typeof a === "number" ? { v: `${Math.round(a)} m${get(it, 5, le)?.[0] === 1 ? " below sea level" : ""}` } : { v: fields }; }
    case "direction": { const d = get(it, 0x11, le); return typeof d === "number" ? { v: `${Math.round(d)}° (${compass(d)})` } : { v: fields }; }
    case "gpstime": { const d = get(it, 0x1d, le), t = get(it, 7, le); return { v: [d, Array.isArray(t) ? t.map(x => String(Math.floor(x)).padStart(2, "0")).join(":") + " UTC" : ""].filter(Boolean).join(" ") || fields }; }
    case "camera": return { v: str([0x10f, 0x110]) || fields };
    case "lens": return { v: str([0xa434, 0xa433]) || fields };
    case "serial": return { v: str([0xa431, 0xa435, 0xa420]) || fields };
    case "owner": return { v: str([0x13b, 0xa430, 0x8298]) || fields };
    case "software": return { v: str([0x131, 0x13c]) || fields };
    case "description": return { v: str([0x10e]) || fields };
    case "datetime": {
      const p = parseDate(get(it, 0x9003, le) || get(it, 0x132, le) || get(it, 0x9004, le)), off = get(it, 0x9011, le) || get(it, 0x9010, le);
      return { v: p ? `${p.d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, ${clock(p)}${off ? ` (UTC${off})` : ""}` : fields,
        modeNote: { date: "The time is set to midnight; the date stays." } };
    }
    case "orientation": { const o = get(it, 0x112, le); return { v: ["", "Normal", "Mirrored", "Rotate 180°", "Mirrored, rotate 180°", "Mirrored, rotate 90°", "Rotate 90° clockwise", "Mirrored, rotate 270°", "Rotate 90° anticlockwise"][o] || "Normal" }; }
    case "settings": {
      const parts = [], f = get(it, 0x829d, le), e = get(it, 0x829a, le), iso = get(it, 0x8827, le), fl = get(it, 0x920a, le);
      if (f) parts.push(`ƒ/${+f.toFixed(1)}`); if (e) parts.push(e >= 1 ? `${e} s` : `1/${Math.round(1 / e)} s`);
      if (iso) parts.push(`ISO ${Array.isArray(iso) ? iso[0] : iso}`); if (fl) parts.push(`${+fl.toFixed(1)} mm`);
      return { v: parts.join(", ") || fields, n: parts.length ? `${fields} in total` : "" };
    }
    case "technical": return { v: fields, n: "Resolution, colour space and similar." };
    case "makernote": return { v: kb(it.entries.reduce((s, e) => s + e.raw.length, 0)) };
    case "thumbnail": return { v: kb(it.thumb.length), thumb: URL.createObjectURL(new Blob([it.thumb], { type: "image/jpeg" })) };
    case "comment": return { v: it.segs.map(s => new TextDecoder().decode(s.data)).join(" ").slice(0, 200) };
    default: return { v: kb(it.segs.reduce((s, x) => s + x.raw.length, 0)) };
  }
}

// ---------- writing ----------
export function choiceOf(doc, id) { return doc.items.find(i => i.id === id)?.choice || "absent"; }
export function build(doc) {
  const ch = id => choiceOf(doc, id), le = doc.le;
  const keepEntry = e => {
    const id = classify(e), c = ch(id);
    if (c === "remove") return false;
    if (id === "gps" && c === "approx" && (e.tag === 2 || e.tag === 4)) {
      const v = approx(Math.abs(doc[e.tag === 2 ? "lat" : "lon"])), d = Math.floor(v);
      return rationals([d, Math.round((v - d) * 60), 0], le, 1);
    }
    if (id === "datetime" && c === "date") {
      if ([0x9003, 0x9004, 0x132].includes(e.tag)) { const p = parseDate(value(e, le)); return p ? asciiValue(`${p.ymd} 00:00:00`) : false; }
      return false; // time zone and sub-second fields
    }
    return true;
  };
  return buildClean(doc.segs, doc.ex, keepEntry, ch("thumbnail") === "keep", kind => ch(kind) === "remove");
}
export function outName(doc, n) {
  if (doc.rename) return `photo${n ? "-" + n : ""}.jpg`;
  return doc.file.name.replace(/(\.jpe?g)?$/i, "-clean.jpg");
}
export async function verify(doc, blob) {
  const segs = readSegments(await blob.arrayBuffer());
  return (await imageFingerprint(segs)) === doc.imageHash;
}

// ---------- plain-language summary ----------
// after=false describes the original file; after=true describes the cleaned copy with the current choices.
export function story(doc, after) {
  const c = id => after ? choiceOf(doc, id) : (doc.items.some(i => i.id === id) ? "keep" : "absent");
  const f = doc.facts, bits = [], extra = [];
  let level = "safe";
  const gps = c("gps");
  if (doc.lat != null && gps === "keep") { bits.push(`was taken at ${fmtLL(doc.lat, doc.lon, 4)}${doc.place ? `, near ${doc.place.name}, ${doc.place.country}` : ""}`); level = "location"; }
  else if (doc.lat != null && gps === "approx") { bits.push(`was taken somewhere within about 10 km of ${doc.place ? `${doc.place.name}, ${doc.place.country}` : fmtLL(approx(doc.lat), approx(doc.lon), 1)}`); level = "area"; }
  const p = parseDate(f.when), dt = c("datetime");
  if (p && dt === "keep") bits.push(`at ${clock(p)} on ${longDate(p)}`);
  else if (p && dt === "date") bits.push(`on ${longDate(p)}`);
  if (p && (dt === "keep" || dt === "date") && level === "safe") level = "time";
  if (f.camera?.length && c("camera") === "keep") { bits.push(`with ${/^[aeiou]/i.test(f.camera[0]) ? "an" : "a"} ${f.camera.join(" ")}`); if (level === "safe") level = "device"; }
  if (f.serials.length && c("serial") === "keep") { extra.push(`It carries the serial number ${f.serials[0]}, which links it to every other photo from the same device.`); if (level === "safe") level = "device"; }
  if (f.owner && c("owner") === "keep") { extra.push(`The file names its owner as “${f.owner}”.`); if (level !== "location") level = "person"; }
  if (c("thumbnail") === "keep") extra.push("It also contains a small preview copy of the photo.");
  if (["xmp", "iptc", "otherapp"].some(k => c(k) === "keep")) extra.push("It contains extra data from editing apps, which can include names or places.");
  if (revealingName(doc.file.name) && (!after || !doc.rename)) extra.push("The file name itself shows when it was taken.");
  if (bits.length && !bits[0].startsWith("was taken")) bits[0] = "was taken " + bits[0];
  const sentence = bits.length ? `Someone with this photo can tell it ${bits.join(", ")}.` : "";
  const text = [sentence, ...extra].filter(Boolean).join(" ") || (after ? "Nothing personal. The cleaned copy carries no details about you." : "Nothing personal. This file carries no details about you.");
  return { text, level };
}
export const VERDICT = {
  location: { label: "Reveals where you were", cls: "bad" },
  area: { label: "Reveals your rough area", cls: "warn" },
  person: { label: "Reveals your name", cls: "bad" },
  device: { label: "Identifies your device", cls: "warn" },
  content: { label: "Contains hidden content", cls: "bad" },
  visible: { label: "Shows personal details", cls: "bad" },
  time: { label: "Shows only the date and time", cls: "good" },
  safe: { label: "Safe to share", cls: "good" },
};
