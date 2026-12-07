import { readSegments, parseExif, allEntries, value, buildClean, imageFingerprint } from "./jpeg.js";

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Each item the user sees groups one or more raw metadata entries.
// risk: "high" (location), "mid" (identifies a person or device), "low" (harmless). remove: ticked by default.
const ITEMS = [
  { id: "gps", group: "Location", label: "GPS position", risk: "high", remove: true },
  { id: "altitude", group: "Location", label: "Altitude", risk: "high", remove: true },
  { id: "direction", group: "Location", label: "Direction", risk: "high", remove: true },
  { id: "gpstime", group: "Location", label: "GPS time", risk: "high", remove: true },
  { id: "gpsother", group: "Location", label: "Other GPS data", risk: "high", remove: true },
  { id: "camera", group: "Device", label: "Camera", risk: "mid", remove: true, note: "Tells people which phone or camera you own." },
  { id: "lens", group: "Device", label: "Lens", risk: "mid", remove: true },
  { id: "serial", group: "Device", label: "Serial numbers", risk: "mid", remove: true, note: "Unique to one device. Can link this photo to others from the same phone." },
  { id: "software", group: "Device", label: "Software", risk: "mid", remove: true },
  { id: "makernote", group: "Device", label: "Maker data", risk: "mid", remove: true, note: "Hidden manufacturer data. Can contain serial numbers and settings." },
  { id: "owner", group: "Personal", label: "Name / copyright", risk: "mid", remove: true, note: "A name stored in the file." },
  { id: "description", group: "Personal", label: "Description", risk: "mid", remove: true },
  { id: "xmp", group: "Personal", label: "XMP data", risk: "mid", remove: true, note: "Added by editing apps. Can contain location, editing history or names." },
  { id: "iptc", group: "Personal", label: "IPTC data", risk: "mid", remove: true, note: "Captions, keywords, names and places added by some apps." },
  { id: "comment", group: "Personal", label: "Comment", risk: "mid", remove: true },
  { id: "otherapp", group: "Personal", label: "Other app data", risk: "mid", remove: true, note: "Extra data written by an app or camera." },
  { id: "datetime", group: "Time", label: "Taken", risk: "mid", remove: false, note: "Shows when you were at this place." },
  { id: "thumbnail", group: "Image", label: "Preview image", risk: "mid", remove: true, note: "A small copy of the photo. If you cropped or edited it, this may still show the original." },
  { id: "orientation", group: "Image", label: "Orientation", risk: "low", remove: false, note: "Removing this may show the photo sideways." },
  { id: "settings", group: "Image", label: "Camera settings", risk: "low", remove: false },
  { id: "technical", group: "Image", label: "Technical", risk: "low", remove: false },
];

function classify(e) {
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

let state = null;

// ---------- reading a file ----------
async function open(file) {
  $("#error").hidden = true;
  try {
    const buf = await file.arrayBuffer();
    const segs = readSegments(buf);
    const exSeg = segs.find(s => s.kind === "exif");
    const ex = exSeg ? parseExif(exSeg) : null;
    const entries = ex ? allEntries(ex.ifd0) : [];
    const byItem = {};
    for (const e of entries) (byItem[classify(e)] ||= { entries: [] }).entries.push(e);
    if (ex?.ifd1 && ex.thumb) byItem.thumbnail = { entries: ex.ifd1.entries, thumb: ex.thumb };
    for (const s of segs) if (["xmp", "iptc", "comment", "otherapp"].includes(s.kind)) (byItem[s.kind] ||= { segs: [] }).segs.push(s);
    const items = ITEMS.filter(i => byItem[i.id]).map(i => ({ ...i, ...byItem[i.id], on: i.remove, text: describe(i.id, byItem[i.id], ex?.le) }));
    state = { file, buf, segs, ex, items, origUrl: URL.createObjectURL(file), cleanUrl: null, view: "orig" };
    render();
  } catch (err) {
    $("#error").textContent = err.message || "Couldn't read this file.";
    $("#error").hidden = false;
  }
}

// ---------- turning raw values into readable text ----------
const get = (it, tag, le) => { const e = it.entries?.find(x => x.tag === tag); return e ? value(e, le) : undefined; };
function dms(v, ref) { if (!Array.isArray(v)) return null; const d = v[0] + (v[1] || 0) / 60 + (v[2] || 0) / 3600; return ref === "S" || ref === "W" ? -d : d; }
const kb = n => n < 1024 ? n + " bytes" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(2) + " MB";
function compass(deg) { return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8]; }
function exifDate(s) {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s || ""); if (!m) return s;
  const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, ${m[4]}:${m[5]}:${m[6]}`;
}
function describe(id, it, le) {
  const str = tags => tags.map(t => get(it, t, le)).filter(v => typeof v === "string" && v).join(" · ");
  const n = it.entries?.length || 0, fields = n === 1 ? "1 field" : n + " fields";
  switch (id) {
    case "gps": {
      const lat = dms(get(it, 2, le), get(it, 1, le)), lon = dms(get(it, 4, le), get(it, 3, le));
      if (lat == null || lon == null || (lat === 0 && lon === 0)) return { v: fields };
      const ll = `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? "S" : "N"}, ${Math.abs(lon).toFixed(5)}° ${lon < 0 ? "W" : "E"}`;
      return { v: ll, link: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`, n: "Points to an exact spot. If taken at home, this is your address.", risk: true };
    }
    case "altitude": { const a = get(it, 6, le); return typeof a === "number" ? { v: `${Math.round(a)} m${get(it, 5, le)?.[0] === 1 ? " below sea level" : ""}` } : { v: fields }; }
    case "direction": { const d = get(it, 0x11, le); return typeof d === "number" ? { v: `${Math.round(d)}° (${compass(d)})`, n: "Which way the camera was facing." } : { v: fields }; }
    case "gpstime": { const d = get(it, 0x1d, le), t = get(it, 7, le); return { v: [d, Array.isArray(t) ? t.map(x => String(Math.floor(x)).padStart(2, "0")).join(":") + " UTC" : ""].filter(Boolean).join(" ") || fields }; }
    case "camera": return { v: str([0x10f, 0x110]) || fields };
    case "lens": return { v: str([0xa434, 0xa433]) || fields };
    case "serial": return { v: str([0xa431, 0xa435, 0xa420]) || fields };
    case "owner": return { v: str([0x13b, 0xa430, 0x8298]) || fields };
    case "software": return { v: str([0x131, 0x13c]) || fields };
    case "description": return { v: str([0x10e]) || fields };
    case "datetime": {
      const t = get(it, 0x9003, le) || get(it, 0x132, le) || get(it, 0x9004, le), off = get(it, 0x9011, le) || get(it, 0x9010, le);
      return { v: t ? `${exifDate(t)}${off ? ` (UTC${off})` : ""}` : fields };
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

// ---------- page ----------
function render() {
  const { items, file } = state;
  $("#start").hidden = true; $("#result").hidden = false;
  $("#fname").textContent = file.name;
  const total = items.reduce((s, i) => s + (i.id === "thumbnail" ? 1 : i.entries?.length || i.segs?.length || 1), 0);
  const loc = items.filter(i => i.group === "Location").length;
  if (!items.length) {
    $("#title").textContent = "This photo has no hidden metadata.";
    $("#sub").innerHTML = "There's nothing to remove. It's safe to share as it is.";
  } else {
    $("#title").textContent = `This photo has ${total} metadata field${total === 1 ? "" : "s"}.`;
    $("#sub").innerHTML = (loc ? `<em>${loc} of them ${loc === 1 ? "reveals" : "reveal"} where it was taken.</em> ` : "No location data found. ") + "Tick what you want removed.";
  }
  let html = "", group = "";
  items.forEach((it, k) => {
    if (it.group !== group) { group = it.group; html += `<h2>${group}</h2>`; }
    const t = it.text, note = t.n || it.note;
    html += `<label class="r${it.on ? " on" : ""}" data-k="${k}"><input type="checkbox"${it.on ? " checked" : ""}><span class="k">${esc(it.label)}</span>
      <span class="v"><span class="t">${esc(t.v)}</span>${t.link ? `<a href="${t.link}" target="_blank" rel="noopener">map</a>` : ""}
      ${note ? `<span class="n${it.risk === "high" || t.risk ? " risk" : ""}">${esc(note)}</span>` : ""}${t.thumb ? `<img src="${t.thumb}" alt="Embedded preview">` : ""}</span></label>`;
  });
  $("#list").innerHTML = html;
  $("#list").querySelectorAll(".r input").forEach(cb => cb.onchange = () => {
    const row = cb.closest(".r"); items[+row.dataset.k].on = cb.checked; row.classList.toggle("on", cb.checked); update();
  });
  $("#save").hidden = $("#all").hidden = !items.length;
  update();
}

let updateId = 0;
async function update() {
  const id = ++updateId, { items, segs, ex, file } = state;
  const off = new Set(items.filter(i => i.on).map(i => i.id));
  $("#count").textContent = items.length ? `${off.size} of ${items.length} selected` : "";
  $("#all").textContent = off.size === items.length ? "Select none" : "Select all";
  const blob = buildClean(segs, ex, e => !off.has(classify(e)), !off.has("thumbnail"), kind => off.has(kind));
  if (state.cleanUrl) URL.revokeObjectURL(state.cleanUrl);
  state.clean = blob; state.cleanUrl = URL.createObjectURL(blob);
  $("#fsize").textContent = `${kb(file.size)} → ${kb(blob.size)}`;
  const cleanSegs = readSegments(await blob.arrayBuffer());
  const [a, b] = await Promise.all([imageFingerprint(segs), imageFingerprint(cleanSegs)]);
  const px = await comparePixels(state.origUrl, state.cleanUrl);
  if (id !== updateId) return;
  state.px = px;
  const same = a === b && px.changed === 0;
  $("#proof").innerHTML = same
    ? `<b>Picture unchanged.</b> ${px.total.toLocaleString("en")} of ${px.total.toLocaleString("en")} pixels are identical, and the image data is copied byte for byte. Only metadata is removed.<code>image data sha-256 &nbsp;${a.slice(0, 6)}…${a.slice(-6)} = ${b.slice(0, 6)}…${b.slice(-6)}</code>`
    : `<b class="bad">The picture differs.</b> ${px.changed.toLocaleString("en")} pixels changed. Please report this.`;
  show(state.view);
}

async function decode(url) {
  const img = new Image(); img.src = url; await img.decode();
  let bmp;
  try { bmp = await createImageBitmap(img, { imageOrientation: "none" }); } catch { bmp = await createImageBitmap(img); }
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d");
  g.drawImage(bmp, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
}
async function comparePixels(u1, u2) {
  const [a, b] = await Promise.all([decode(u1), decode(u2)]);
  const total = a.width * a.height;
  if (a.width !== b.width || a.height !== b.height) return { total, changed: total, a, b };
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) changed++;
  return { total, changed, a, b };
}

function show(v) {
  state.view = v;
  document.querySelectorAll(".seg button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  const img = $("#img"), cv = $("#diff");
  if (v === "diff") {
    const { a, b } = state.px; cv.width = a.width; cv.height = a.height;
    const out = new ImageData(a.width, a.height);
    for (let i = 0; i < a.data.length; i += 4) { const d = Math.min(255, 20 * (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]))); out.data[i] = d; out.data[i + 1] = d * 0.2; out.data[i + 2] = d * 0.1; out.data[i + 3] = 255; }
    cv.getContext("2d").putImageData(out, 0, 0);
    img.hidden = true; cv.hidden = false;
    $("#diffnote").textContent = state.px.changed ? "Red marks pixels that changed between the original and the cleaned photo." : "All black: not a single pixel differs between the original and the cleaned photo.";
    $("#diffnote").hidden = false;
  } else {
    img.src = v === "clean" ? state.cleanUrl : state.origUrl;
    img.hidden = false; cv.hidden = true; $("#diffnote").hidden = true;
  }
}

function download() {
  const a = document.createElement("a");
  a.href = state.cleanUrl; a.download = state.file.name.replace(/(\.jpe?g)?$/i, "-clean.jpg");
  a.click();
}

// ---------- wiring ----------
const drop = $("#drop");
$("#file").onchange = e => e.target.files[0] && open(e.target.files[0]);
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => e.dataTransfer.files[0] && open(e.dataTransfer.files[0]));
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => { e.preventDefault(); if (e.dataTransfer.files[0]) open(e.dataTransfer.files[0]); });
$("#sample").onclick = async () => { const r = await fetch("sample.jpg"); open(new File([await r.blob()], "sample.jpg", { type: "image/jpeg" })); };
document.querySelectorAll(".seg button").forEach(b => b.onclick = () => show(b.dataset.v));
$("#save").onclick = download;
$("#all").onclick = () => { const all = state.items.some(i => !i.on); state.items.forEach(i => i.on = all); render(); };
$("#again").onclick = () => { $("#result").hidden = true; $("#start").hidden = false; $("#file").value = ""; };
