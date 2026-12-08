import { analyze, VERDICT, PRESETS, MODE_LABEL, applyPreset, saveCustom, savedPreset, rememberPreset, kb } from "./analyze.js";
import { open, outName, short, worse } from "./files.js";
import { makeZip } from "./zip.js";
import { scan, hideAreas } from "./visible.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const VIEWS = ["start", "batch", "result", "compare"];
function view(v) { for (const x of VIEWS) $("#" + x).hidden = x !== v; window.scrollTo(0, 0); }

let docs = [], cur = null, skipped = [];

function fillPresets(sel, value) {
  sel.innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join("");
  sel.value = value;
}

// ---------- opening files ----------
async function openFiles(files, append = false) {
  files = [...files];
  $("#error").hidden = true;
  if (!append) { docs = []; skipped = []; }
  const preset = savedPreset();
  for (const f of files) {
    try { const d = await open(f); applyPreset(d, preset); docs.push(d); }
    catch (e) { skipped.push({ name: f.name, why: e.message || "Couldn't read this file." }); }
  }
  if (!docs.length) { view("start"); $("#error").textContent = skipped.map(s => `${s.name}: ${s.why}`).join(" "); $("#error").hidden = false; return; }
  if (docs.length === 1 && !skipped.length && !append) openDetail(docs[0]); else renderBatch();
}

// ---------- batch ----------
function verdictTag(s) { const v = VERDICT[s.level]; return `<span class="verdict ${v.cls}">${v.label}</span>`; }
const thumb = d => d.kind === "image" ? `<img src="${d.origUrl}" alt="">` : `<span class="ext">${esc(d.ext)}</span>`;
function renderBatch() {
  view("batch");
  const n = docs.length, loc = docs.filter(d => ["location", "area"].includes(d.story(false).level)).length;
  const people = docs.filter(d => d.items.some(i => i.level === "person" || i.id === "owner")).length;
  $("#bTitle").textContent = `${n} file${n === 1 ? "" : "s"} checked`;
  const parts = [loc ? `<em>${loc} of ${n} reveal${loc === 1 ? "s" : ""} where ${loc === 1 ? "it was" : "they were"} made.</em>` : "None of them reveal a location."];
  if (people) parts.push(`${people} contain${people === 1 ? "s" : ""} a name.`);
  if (skipped.length) parts.push(`Skipped ${skipped.length}: ${skipped.map(s => `${esc(s.name)} (${esc(s.why)})`).join(", ")}`);
  $("#bSub").innerHTML = parts.join(" ");
  fillPresets($("#bPreset"), docs.every(d => d.preset === docs[0].preset) ? docs[0].preset : "custom");
  $("#bRename").checked = docs.some(d => d.rename);
  $("#bRows").innerHTML = docs.map((d, i) => `<tr><td>${thumb(d)}</td><td class="nm">${esc(d.file.name)}<span>${kb(d.file.size)}</span></td>
    <td>${verdictTag(d.story(false))}</td><td>${verdictTag(d.story(true))}</td><td><button class="lnk" data-open="${i}">Review</button></td></tr>`).join("");
  $("#bRows").querySelectorAll("[data-open]").forEach(b => b.onclick = () => openDetail(docs[+b.dataset.open]));
  $("#bProof").textContent = "";
}
$("#bPreset").onchange = e => { const p = e.target.value; rememberPreset(p); docs.forEach(d => applyPreset(d, p)); renderBatch(); };
$("#bRename").onchange = e => { docs.forEach(d => d.rename = e.target.checked); };
$("#bAdd").onclick = () => { $("#file").dataset.append = "1"; $("#file").click(); };
$("#bZip").onclick = async () => {
  const btn = $("#bZip"); btn.disabled = true; btn.textContent = "Preparing…";
  try {
    const files = [], used = new Set(); let ok = 0;
    for (const [i, d] of docs.entries()) {
      const blob = await finalBlob(d); if (hiding(d).length || (await d.verify(blob)).ok) ok++;
      let name = outName(d, d.rename ? i + 1 : 0); while (used.has(name)) name = name.replace(/(\.\w+)$/, "-" + i + "$1"); used.add(name);
      files.push({ name, blob });
    }
    download(await makeZip(files), "unpinned-files.zip");
    $("#bProof").innerHTML = ok === docs.length ? `<b class="good-t">All ${ok} files verified.</b> Their content matches the originals.` : `<b class="bad-t">${docs.length - ok} file(s) failed the check.</b> Please report this.`;
  } catch (e) { $("#bProof").innerHTML = `<b class="bad-t">Something went wrong:</b> ${esc(e.message)}`; }
  btn.disabled = false; btn.textContent = "Download all as ZIP";
};

// ---------- single file ----------
function openDetail(d) {
  cur = d; cur.view = "orig";
  view("result");
  $("#backWrap").hidden = docs.length < 2;
  $("#fname").textContent = d.file.name;
  fillPresets($("#preset"), d.preset);
  const n = d.type === "jpeg" ? d.items.reduce((s, i) => s + (i.id === "thumbnail" ? 1 : i.entries?.length || i.segs?.length || 1), 0) : d.items.length;
  const what = d.type === "jpeg" ? `metadata field${n === 1 ? "" : "s"}` : `kind${n === 1 ? "" : "s"} of hidden information`;
  $("#title").textContent = d.items.length ? `This ${d.noun} has ${n} ${what}.` : `This ${d.noun} has no hidden metadata.`;
  $(".seg").hidden = d.kind === "document";
  $(".seg [data-v=diff]").hidden = d.kind !== "image";
  renderFinds();
  renderList();
}
function renderList() {
  const d = cur;
  let html = "", group = "";
  d.items.forEach((it, k) => {
    if (it.group !== group) { group = it.group; html += `<h2>${group}</h2>`; }
    const t = it.text, note = t.n || it.note, gone = it.choice !== "keep", multi = it.modes.length > 2, fixed = it.modes.length < 2;
    const ctrl = multi ? `<span class="modes">${it.modes.map(m => `<button data-k="${k}" data-m="${m}" class="${it.choice === m ? "on" : ""}">${MODE_LABEL[m]}</button>`).join("")}</span>` : "";
    const box = multi || fixed ? "<span></span>" : `<input type="checkbox"${gone ? " checked" : ""}>`;
    html += `<label class="r${gone && !multi ? " on" : ""}${multi ? " multi" : ""}${fixed ? " fixed" : ""}" data-k="${k}">${box}<span class="k">${esc(it.label)}</span>
      <span class="v"><span class="t">${esc(t.v)}</span>${t.link ? `<a href="${t.link}" target="_blank" rel="noopener">map</a>` : ""}
      ${t.place ? `<span class="n">${esc(t.place)}</span>` : ""}
      ${note ? `<span class="n${it.risk === "high" || t.risk ? " risk" : ""}">${esc(note)}</span>` : ""}
      ${t.modeNote?.[it.choice] ? `<span class="n">${esc(t.modeNote[it.choice])}</span>` : ""}
      ${t.thumb ? `<img src="${t.thumb}" alt="Embedded preview">` : ""}${ctrl}</span></label>`;
  });
  $("#list").innerHTML = html;
  $("#list").querySelectorAll(".r input").forEach(cb => cb.onchange = () => { const it = cur.items[+cb.closest(".r").dataset.k]; setChoice(it, cb.checked ? it.modes[0] : "keep"); });
  $("#list").querySelectorAll(".modes button").forEach(b => b.onclick = e => { e.preventDefault(); setChoice(cur.items[+b.dataset.k], b.dataset.m); });
  update();
}
function setChoice(it, m) {
  it.choice = m; cur.preset = "custom"; $("#preset").value = "custom";
  saveCustom(cur.items); renderList();
}
$("#preset").onchange = e => { rememberPreset(e.target.value); applyPreset(cur, e.target.value); renderList(); };
$("#rename").onchange = e => { cur.rename = e.target.checked; update(); };

let updateId = 0;
async function update() {
  const id = ++updateId, d = cur;
  const changing = d.items.filter(i => i.choice !== "keep").length;
  $("#count").textContent = d.items.length ? `${changing} of ${d.items.length} removed or reduced` : "";
  for (const [k, s] of [["Now", d.story(false)], ["After", d.story(true)]]) {
    const lv = pictureLevel(d, k === "After", s.level), v = VERDICT[lv]; $("#v" + k).textContent = v.label; $("#v" + k).className = "verdict " + v.cls; $("#s" + k).textContent = s.text + pictureStory(d, k === "After");
  }
  $("#rename").checked = d.rename;
  const n = docs.length > 1 ? docs.indexOf(d) + 1 : 0;
  $("#newname").textContent = outName({ ...d, rename: true }, n);
  d.saveName = outName(d, n);
  const reveals = d.nameReveals ?? (d.type === "jpeg" && d.rename);
  $("#rnwhy").textContent = reveals ? `The name “${d.file.name}” shows when it was made.` : "";
  $("#save").textContent = `Download cleaned ${d.noun}`;
  let blob;
  try { blob = await finalBlob(d); } catch (e) { if (id === updateId) $("#proof").innerHTML = `<b class="bad-t">Couldn't clean this file:</b> ${esc(e.message)}`; return; }
  if (id !== updateId) return;
  if (d.cleanUrl) URL.revokeObjectURL(d.cleanUrl);
  d.clean = blob; d.cleanUrl = URL.createObjectURL(blob);
  $("#fsize").textContent = `${kb(d.file.size)} → ${kb(blob.size)}`;
  const v = await d.verify(blob);
  if (d.kind === "image" && hiding(d).length) {
    const px = await compareHidden(d.file, blob, hiding(d));
    if (id !== updateId) return;
    d.px = px;
    const n = hiding(d).length;
    $("#proof").innerHTML = px.outsideMax <= 24 && px.outsideVisible === 0
      ? `<b>Only the ${n === 1 ? "area" : `${n} areas`} you chose ${n === 1 ? "was" : "were"} changed.</b> ${px.inside.toLocaleString("en")} pixels inside ${n === 1 ? "it were" : "them were"} covered. Hiding areas means the picture has to be saved again, so the byte-for-byte check doesn't apply here: elsewhere, pixels differ by at most ${px.outsideMax} of 255 levels, which you can't see. The Difference view shows exactly what changed.`
      : `<b class="bad-t">The picture changed outside the hidden areas.</b> Please report this.`;
  } else if (d.kind === "image") {
    const px = await comparePixels(d.origUrl, d.cleanUrl);
    if (id !== updateId) return;
    d.px = px;
    const same = v.ok && px.changed === 0, a = d.imageHash;
    $("#proof").innerHTML = same
      ? `<b>Picture unchanged.</b> ${px.total.toLocaleString("en")} of ${px.total.toLocaleString("en")} pixels are identical, and the image data is copied byte for byte. Only metadata is removed.${a ? `<code>image data sha-256 &nbsp;${short(a)} = ${short(a)}</code>` : ""}`
      : `<b class="bad-t">The picture differs.</b> ${px.changed.toLocaleString("en")} pixels changed. Please report this.`;
  } else {
    if (id !== updateId) return;
    $("#proof").innerHTML = v.ok ? `<b>${d.kind === "video" ? "Video unchanged." : "Content unchanged."}</b> ${v.html}` : `<b class="bad-t">The content differs.</b> Please report this.`;
  }
  show(d.view);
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
// Pixels compared upright, because a picture with hidden areas is saved upright.
async function compareHidden(orig, clean, boxes) {
  const get = async b => { const bmp = await createImageBitmap(b), c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d"); g.drawImage(bmp, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const [a, b] = await Promise.all([get(orig), get(clean)]);
  const total = a.width * a.height;
  if (a.width !== b.width || a.height !== b.height) return { total, changed: total, inside: 0, outsideMax: 255, outsideVisible: total, a, b };
  const mask = new Uint8Array(total), pad = 2;
  for (const { box: r } of boxes) for (let y = Math.max(0, Math.floor(r.y) - pad); y < Math.min(a.height, Math.ceil(r.y + r.h) + pad); y++) mask.fill(1, y * a.width + Math.max(0, Math.floor(r.x) - pad), y * a.width + Math.min(a.width, Math.ceil(r.x + r.w) + pad));
  let inside = 0, outsideMax = 0, outsideVisible = 0, changed = 0;
  for (let i = 0, p = 0; p < total; i += 4, p++) {
    const m = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    if (m) changed++;
    if (mask[p]) inside++;
    else { if (m > outsideMax) outsideMax = m; if (m > 24) outsideVisible++; }
  }
  return { total, changed, inside, outsideMax, outsideVisible, a, b };
}
function show(v) {
  cur.view = v;
  document.querySelectorAll(".seg button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  const img = $("#img"), cv = $("#diff"), vid = $("#vid"), card = $("#card");
  img.hidden = cv.hidden = vid.hidden = card.hidden = true; $("#diffnote").hidden = true;
  if (cur.kind === "document") {
    card.innerHTML = `<div class="ty">${esc(cur.summary || cur.ext)}</div><div class="fn">${esc(cur.file.name)}</div><div class="sz">${kb(cur.file.size)}</div>`;
    card.hidden = false;
  } else if (cur.kind === "video") {
    const src = v === "clean" ? cur.cleanUrl : cur.origUrl;
    if (vid.src !== src) vid.src = src;
    vid.hidden = false;
  } else if (v === "diff" && cur.px) {
    const { a, b } = cur.px; cv.width = a.width; cv.height = a.height;
    const out = new ImageData(a.width, a.height);
    for (let i = 0; i < a.data.length; i += 4) { const d = Math.min(255, 20 * (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]))); out.data[i] = d; out.data[i + 1] = d * 0.2; out.data[i + 2] = d * 0.1; out.data[i + 3] = 255; }
    cv.getContext("2d").putImageData(out, 0, 0);
    cv.hidden = false;
    $("#diffnote").textContent = hiding(cur).length ? "Bright areas are the parts you chose to hide. Faint speckles elsewhere come from saving the photo again." : cur.px.changed ? "Red marks pixels that changed between the original and the cleaned version." : "All black: not a single pixel differs between the original and the cleaned version.";
    $("#diffnote").hidden = false;
  } else {
    img.src = v === "clean" ? cur.cleanUrl : cur.origUrl;
    img.hidden = false;
  }
  placeOverlay();
}
document.querySelectorAll(".seg button").forEach(b => b.onclick = () => show(b.dataset.v));
function download(blob, name) { const a = document.createElement("a"), u = URL.createObjectURL(blob); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
$("#save").onclick = () => cur.clean && download(cur.clean, cur.saveName);
// ---------- the picture itself ----------
const hiding = d => (d.finds || []).filter(f => f.on);
async function finalBlob(d) {
  const blob = await d.build();
  return hiding(d).length ? hideAreas(d.file, blob, d.type, hiding(d)) : blob;
}
const lower = s => s === "QR code" ? s : s[0].toLowerCase() + s.slice(1);
function listOf(fs) {
  const c = {}; for (const f of fs) c[f.label] = (c[f.label] || 0) + 1;
  const parts = Object.entries(c).map(([l, n]) => n > 1 ? `${n} ${lower(l)}s` : `${/^[aeiou]/i.test(l) ? "an" : "a"} ${lower(l)}`);
  return parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts.at(-1) : parts[0];
}
// What is still readable in the picture counts towards the verdict too.
function pictureLevel(d, after, level) {
  for (const f of d.finds || []) if (f.kind !== "area" && !(after && f.on)) level = worse(level, "visible");
  return level;
}
function pictureStory(d, after) {
  const fs = (d.finds || []).filter(f => f.kind !== "area" && (!after || !f.on));
  if (!d.finds) return "";
  if (!fs.length) return after && d.finds.some(f => f.on) ? " The areas you chose are hidden in the picture." : "";
  return after ? ` Still visible in the picture: ${listOf(fs)}.` : ` The picture itself shows ${listOf(fs)}.`;
}
function renderFinds() {
  const d = cur;
  $("#look").hidden = d.kind !== "image";
  $("#scan").hidden = !!d.finds; $("#scanStep").textContent = ""; $("#drawHint").hidden = !d.finds;
  if (!d.finds) { $("#finds").innerHTML = ""; return; }
  const idw = d.idHint ? `<p class="idwarn">This looks like an ID document (it mentions “${esc(d.idHint)}”). Think twice before sharing it, and hide the numbers and the photo on it.</p>` : "";
  $("#finds").innerHTML = idw + (d.finds.length ? d.finds.map((f, i) => `<label class="r${f.on ? " on" : ""}" data-i="${i}"><input type="checkbox"${f.on ? " checked" : ""}><span class="k">${esc(f.label)}</span>
    <span class="v"><span class="t">${esc(f.text)}</span><span class="n">${f.on ? (["face", "qr", "area"].includes(f.kind) ? "Will be pixelated" : "Will be covered with a black box") : "Left visible"}</span></span></label>`).join("")
    : `<p class="n">Nothing found: no faces, readable personal details or QR codes. Automatic checks can miss things, so look over the picture yourself.</p>`);
  $("#finds").querySelectorAll(".r input").forEach(cb => cb.onchange = () => { d.finds[+cb.closest(".r").dataset.i].on = cb.checked; renderFinds(); update(); });
  placeOverlay();
}
$("#scan").onclick = async () => {
  const d = cur, b = $("#scan"); b.disabled = true;
  try {
    const r = await scan(await createImageBitmap(d.file), s => { if (cur === d) $("#scanStep").textContent = s + "…"; });
    Object.assign(d, { finds: r.found, idHint: r.idHint, scanW: r.width, scanH: r.height });
  } catch (e) { $("#scanStep").textContent = "The check didn't work in this browser: " + e.message; b.disabled = false; return; }
  b.disabled = false;
  if (cur === d) { renderFinds(); update(); }
};
function placeOverlay() {
  const ov = $("#ov"), img = $("#img"), d = cur;
  if (!d?.finds || img.hidden || d.view !== "orig" || !img.naturalWidth) { ov.hidden = true; return; }
  const r = img.getBoundingClientRect(), fr = $("#frame").getBoundingClientRect();
  const s = Math.min(r.width / d.scanW, r.height / d.scanH), w = d.scanW * s, h = d.scanH * s;
  Object.assign(ov.style, { left: r.left - fr.left + (r.width - w) / 2 + "px", top: r.top - fr.top + (r.height - h) / 2 + "px", width: w + "px", height: h + "px" });
  ov.dataset.s = s;
  ov.innerHTML = d.finds.map((f, i) => `<div class="bx${f.on ? "" : " off"}" data-i="${i}" style="left:${f.box.x * s}px;top:${f.box.y * s}px;width:${f.box.w * s}px;height:${f.box.h * s}px"><span>${esc(f.label)}</span></div>`).join("");
  ov.hidden = false;
}
$("#img").addEventListener("load", placeOverlay);
addEventListener("resize", placeOverlay);
{ // drag on the picture to mark an area; click a box to switch it on or off
  const ov = $("#ov"); let start = null, el = null;
  ov.addEventListener("pointerdown", e => {
    e.preventDefault();
    const hit = e.target.closest(".bx");
    if (hit) { const f = cur.finds[+hit.dataset.i]; f.on = !f.on; renderFinds(); update(); return; }
    const r = ov.getBoundingClientRect(); start = { x: e.clientX - r.left, y: e.clientY - r.top };
    el = document.createElement("div"); el.className = "bx"; ov.append(el); ov.setPointerCapture(e.pointerId);
  });
  ov.addEventListener("pointermove", e => {
    if (!start) return;
    const r = ov.getBoundingClientRect(), x = Math.max(0, Math.min(r.width, e.clientX - r.left)), y = Math.max(0, Math.min(r.height, e.clientY - r.top));
    Object.assign(el.style, { left: Math.min(x, start.x) + "px", top: Math.min(y, start.y) + "px", width: Math.abs(x - start.x) + "px", height: Math.abs(y - start.y) + "px" });
  });
  ov.addEventListener("pointerup", () => {
    if (!start) return;
    const s = +ov.dataset.s, b = { x: el.offsetLeft / s, y: el.offsetTop / s, w: el.offsetWidth / s, h: el.offsetHeight / s };
    start = null; el.remove();
    if (b.w * s < 6 || b.h * s < 6) return;
    const n = cur.finds.filter(f => f.kind === "area").length + 1;
    cur.finds.push({ kind: "area", label: "Your area", text: `Area ${n}, marked by you`, box: b, on: true });
    renderFinds(); update();
  });
}
$("#back").onclick = () => renderBatch();
$("#again").onclick = () => { view("start"); $("#file").value = ""; };

// ---------- compare two photos ----------
const pair = [null, null];
function cmpRows(a, b) {
  const f = d => d.facts;
  return [
    ["Serial number", f(a).serials.join(", "), f(b).serials.join(", "), f(a).serials.some(x => f(b).serials.includes(x))],
    ["Camera", f(a).camera?.join(" "), f(b).camera?.join(" ")],
    ["Lens", f(a).lens, f(b).lens],
    ["Software", f(a).software, f(b).software],
    ["Owner name", f(a).owner, f(b).owner],
    ["Place", a.place && `${a.place.name}, ${a.place.country}`, b.place && `${b.place.name}, ${b.place.country}`],
  ].map(([k, x, y, s]) => ({ k, x: x || "", y: y || "", same: s ?? (!!x && x === y) }));
}
function renderCompare() {
  const [a, b] = pair;
  document.querySelectorAll(".pair .drop").forEach((el, i) => {
    const d = pair[i];
    el.classList.toggle("filled", !!d);
    el.querySelector("strong").textContent = d ? d.file.name : i ? "Second photo" : "First photo";
    el.querySelector("span").textContent = d ? "click to change" : "click or drop";
  });
  if (!a || !b) { $("#cmpOut").innerHTML = ""; return; }
  const rows = cmpRows(a, b), serial = rows[0], cam = rows[1];
  let verdict;
  if (serial.same) verdict = `<b class="verdict bad">Same device</b> Both photos carry the same serial number <code>${esc(a.facts.serials.find(x => b.facts.serials.includes(x)))}</code>. Anyone who has both can tell they came from the same phone, and probably the same person.`;
  else if (serial.x && serial.y) verdict = `<b class="verdict good">Different devices</b> The serial numbers don't match.`;
  else if (cam.same) verdict = `<b class="verdict warn">Same camera model</b> There are no serial numbers to compare, so these could be from the same phone or just the same model.`;
  else verdict = `<b class="verdict good">Nothing links them</b> The photos share no identifying details.`;
  $("#cmpOut").innerHTML = `<p class="cmpv">${verdict}</p><table class="files cmp"><thead><tr><th></th><th>${esc(a.file.name)}</th><th>${esc(b.file.name)}</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="k">${r.k}</td><td>${esc(r.x) || '<span class="dim">none</span>'}</td><td>${esc(r.y) || '<span class="dim">none</span>'}</td><td>${r.same ? '<span class="verdict bad">match</span>' : ""}</td></tr>`).join("")}</tbody></table>
    <p class="small">Removing <b>Serial numbers</b> with Unpinned breaks this link.</p>`;
}
async function setPair(i, f) { try { const d = await open(f); pair[i] = d.facts ? d : null; } catch { pair[i] = null; } renderCompare(); }
document.querySelectorAll(".pair .drop").forEach((el, i) => {
  const inp = el.querySelector("input");
  inp.onchange = () => inp.files[0] && setPair(i, inp.files[0]);
  el.addEventListener("dragover", e => { e.preventDefault(); e.stopPropagation(); });
  el.addEventListener("drop", e => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer.files[0]) setPair(i, e.dataTransfer.files[0]); });
});
$("#navCompare").onclick = () => { view("compare"); renderCompare(); };
$("#cmpSample").onclick = async () => {
  const get = async n => new File([await (await fetch(n)).blob()], n, { type: "image/jpeg" });
  await setPair(0, await get("sample.jpg")); await setPair(1, await get("sample-2.jpg"));
};

// ---------- wiring ----------
const drop = $("#drop");
$("#file").onchange = e => { const app = e.target.dataset.append === "1"; e.target.dataset.append = ""; if (e.target.files.length) openFiles(e.target.files, app); e.target.value = ""; };
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, () => drop.classList.remove("over")));
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => { e.preventDefault(); if ($("#compare").hidden && e.dataTransfer.files.length) openFiles(e.dataTransfer.files, !$("#batch").hidden); });
$("#sample").onclick = async () => { const r = await fetch("sample.jpg"); openFiles([new File([await r.blob()], "IMG_20261102_184207.jpg", { type: "image/jpeg" })]); };
