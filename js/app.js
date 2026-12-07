import { analyze, build, outName, verify, story, VERDICT, PRESETS, MODE_LABEL, applyPreset, saveCustom, savedPreset, rememberPreset, kb, revealingName } from "./analyze.js";
import { readSegments, imageFingerprint } from "./jpeg.js";
import { makeZip } from "./zip.js";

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
    try {
      if (!/\.jpe?g$/i.test(f.name) && f.type !== "image/jpeg") throw new Error("Only JPEG photos are supported for now.");
      const d = await analyze(f); applyPreset(d, preset); docs.push(d);
    } catch (e) { skipped.push({ name: f.name, why: e.message }); }
  }
  if (!docs.length) { view("start"); $("#error").textContent = skipped.map(s => `${s.name}: ${s.why}`).join(" "); $("#error").hidden = false; return; }
  if (docs.length === 1 && !skipped.length && !append) openDetail(docs[0]); else renderBatch();
}

// ---------- batch ----------
function verdictTag(s) { const v = VERDICT[s.level]; return `<span class="verdict ${v.cls}">${v.label}</span>`; }
function renderBatch() {
  view("batch");
  const n = docs.length, loc = docs.filter(d => d.lat != null).length, dev = docs.filter(d => d.facts.serials.length || d.facts.camera?.length).length;
  $("#bTitle").textContent = `${n} photo${n === 1 ? "" : "s"} checked`;
  const parts = [];
  parts.push(loc ? `<em>${loc} of ${n} contain${loc === 1 ? "s" : ""} the location where ${loc === 1 ? "it was" : "they were"} taken.</em>` : "None of them contain a location.");
  if (dev) parts.push(`${dev} identif${dev === 1 ? "ies" : "y"} the device.`);
  if (skipped.length) parts.push(`Skipped ${skipped.length} file${skipped.length === 1 ? "" : "s"} that ${skipped.length === 1 ? "isn't a JPEG photo" : "aren't JPEG photos"}: ${skipped.map(s => esc(s.name)).join(", ")}.`);
  $("#bSub").innerHTML = parts.join(" ");
  fillPresets($("#bPreset"), docs.every(d => d.preset === docs[0].preset) ? docs[0].preset : "custom");
  $("#bRename").checked = docs.some(d => d.rename);
  $("#bRows").innerHTML = docs.map((d, i) => `<tr><td><img src="${d.origUrl}" alt=""></td><td class="nm">${esc(d.file.name)}<span>${kb(d.file.size)}</span></td>
    <td>${verdictTag(story(d, false))}</td><td>${verdictTag(story(d, true))}</td><td><button class="lnk" data-open="${i}">Review</button></td></tr>`).join("");
  $("#bRows").querySelectorAll("[data-open]").forEach(b => b.onclick = () => openDetail(docs[+b.dataset.open]));
  $("#bProof").textContent = "";
}
$("#bPreset").onchange = e => { const p = e.target.value; rememberPreset(p); docs.forEach(d => applyPreset(d, p)); renderBatch(); };
$("#bRename").onchange = e => { docs.forEach(d => d.rename = e.target.checked); };
$("#bAdd").onclick = () => { $("#file").dataset.append = "1"; $("#file").click(); };
$("#bZip").onclick = async () => {
  const btn = $("#bZip"); btn.disabled = true; btn.textContent = "Preparing…";
  const files = [], used = new Set(); let ok = 0;
  for (const [i, d] of docs.entries()) {
    const blob = build(d); if (await verify(d, blob)) ok++;
    let name = outName(d, d.rename ? i + 1 : 0); while (used.has(name)) name = name.replace(/(\.jpg)$/, "-" + i + "$1"); used.add(name);
    files.push({ name, blob });
  }
  download(await makeZip(files), "unpinned-photos.zip");
  $("#bProof").innerHTML = ok === docs.length ? `<b class="good-t">All ${ok} pictures verified unchanged.</b> Their image data fingerprints match the originals.` : `<b class="bad-t">${docs.length - ok} picture(s) failed the check.</b> Please report this.`;
  btn.disabled = false; btn.textContent = "Download all as ZIP";
};

// ---------- single photo ----------
function openDetail(d) {
  cur = d; cur.view = "orig";
  view("result");
  $("#backWrap").hidden = docs.length < 2;
  $("#fname").textContent = d.file.name;
  fillPresets($("#preset"), d.preset);
  const total = d.items.reduce((s, i) => s + (i.id === "thumbnail" ? 1 : i.entries?.length || i.segs?.length || 1), 0);
  $("#title").textContent = d.items.length ? `This photo has ${total} metadata field${total === 1 ? "" : "s"}.` : "This photo has no hidden metadata.";
  renderList();
}
function renderList() {
  const d = cur;
  let html = "", group = "";
  d.items.forEach((it, k) => {
    if (it.group !== group) { group = it.group; html += `<h2>${group}</h2>`; }
    const t = it.text, note = t.n || it.note, gone = it.choice === "remove", multi = it.modes.length > 2;
    const ctrl = multi ? `<span class="modes">${it.modes.map(m => `<button data-k="${k}" data-m="${m}" class="${it.choice === m ? "on" : ""}">${MODE_LABEL[m]}</button>`).join("")}</span>` : "";
    html += `<label class="r${gone ? " on" : ""}${multi ? " multi" : ""}" data-k="${k}">${multi ? "<span></span>" : `<input type="checkbox"${gone ? " checked" : ""}>`}<span class="k">${esc(it.label)}</span>
      <span class="v"><span class="t">${esc(t.v)}</span>${t.link ? `<a href="${t.link}" target="_blank" rel="noopener">map</a>` : ""}
      ${t.place ? `<span class="n">${esc(t.place)}</span>` : ""}
      ${note ? `<span class="n${it.risk === "high" || t.risk ? " risk" : ""}">${esc(note)}</span>` : ""}
      ${t.modeNote?.[it.choice] ? `<span class="n">${esc(t.modeNote[it.choice])}</span>` : ""}
      ${t.thumb ? `<img src="${t.thumb}" alt="Embedded preview">` : ""}${ctrl}</span></label>`;
  });
  $("#list").innerHTML = html;
  $("#list").querySelectorAll(".r input").forEach(cb => cb.onchange = () => setChoice(+cb.closest(".r").dataset.k, cb.checked ? "remove" : "keep"));
  $("#list").querySelectorAll(".modes button").forEach(b => b.onclick = e => { e.preventDefault(); setChoice(+b.dataset.k, b.dataset.m); });
  update();
}
function setChoice(k, m) {
  cur.items[k].choice = m; cur.preset = "custom"; $("#preset").value = "custom";
  saveCustom(cur.items); renderList();
}
$("#preset").onchange = e => { rememberPreset(e.target.value); applyPreset(cur, e.target.value); renderList(); };
$("#rename").onchange = e => { cur.rename = e.target.checked; update(); };

let updateId = 0;
async function update() {
  const id = ++updateId, d = cur;
  const removing = d.items.filter(i => i.choice !== "keep").length;
  $("#count").textContent = d.items.length ? `${removing} of ${d.items.length} removed or reduced` : "";
  for (const [k, s] of [["Now", story(d, false)], ["After", story(d, true)]]) {
    const v = VERDICT[s.level]; $("#v" + k).textContent = v.label; $("#v" + k).className = "verdict " + v.cls; $("#s" + k).textContent = s.text;
  }
  $("#rename").checked = d.rename;
  $("#newname").textContent = outName(d, docs.length > 1 ? docs.indexOf(d) + 1 : 0);
  $("#rnwhy").textContent = revealingName(d.file.name) ? `The name “${d.file.name}” shows when the photo was taken.` : "";
  const blob = build(d);
  if (d.cleanUrl) URL.revokeObjectURL(d.cleanUrl);
  d.clean = blob; d.cleanUrl = URL.createObjectURL(blob);
  $("#fsize").textContent = `${kb(d.file.size)} → ${kb(blob.size)}`;
  const b = await imageFingerprint(readSegments(await blob.arrayBuffer()));
  const px = await comparePixels(d.origUrl, d.cleanUrl);
  if (id !== updateId) return;
  d.px = px;
  const a = d.imageHash, same = a === b && px.changed === 0;
  $("#proof").innerHTML = same
    ? `<b>Picture unchanged.</b> ${px.total.toLocaleString("en")} of ${px.total.toLocaleString("en")} pixels are identical, and the image data is copied byte for byte. Only metadata is removed.<code>image data sha-256 &nbsp;${a.slice(0, 6)}…${a.slice(-6)} = ${b.slice(0, 6)}…${b.slice(-6)}</code>`
    : `<b class="bad-t">The picture differs.</b> ${px.changed.toLocaleString("en")} pixels changed. Please report this.`;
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
function show(v) {
  cur.view = v;
  document.querySelectorAll(".seg button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  const img = $("#img"), cv = $("#diff");
  if (v === "diff" && cur.px) {
    const { a, b } = cur.px; cv.width = a.width; cv.height = a.height;
    const out = new ImageData(a.width, a.height);
    for (let i = 0; i < a.data.length; i += 4) { const d = Math.min(255, 20 * (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]))); out.data[i] = d; out.data[i + 1] = d * 0.2; out.data[i + 2] = d * 0.1; out.data[i + 3] = 255; }
    cv.getContext("2d").putImageData(out, 0, 0);
    img.hidden = true; cv.hidden = false;
    $("#diffnote").textContent = cur.px.changed ? "Red marks pixels that changed between the original and the cleaned photo." : "All black: not a single pixel differs between the original and the cleaned photo.";
    $("#diffnote").hidden = false;
  } else {
    img.src = v === "clean" ? cur.cleanUrl : cur.origUrl;
    img.hidden = false; cv.hidden = true; $("#diffnote").hidden = true;
  }
}
document.querySelectorAll(".seg button").forEach(b => b.onclick = () => show(b.dataset.v));
function download(blob, name) { const a = document.createElement("a"), u = URL.createObjectURL(blob); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
$("#save").onclick = () => download(cur.clean, $("#newname").textContent);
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
  if (serial.same) verdict = `<b class="verdict bad">Same device</b> Both photos carry the same serial number <code>${esc(pair[0].facts.serials.find(x => pair[1].facts.serials.includes(x)))}</code>. Anyone who has both can tell they came from the same phone, and probably the same person.`;
  else if (serial.x && serial.y) verdict = `<b class="verdict good">Different devices</b> The serial numbers don't match.`;
  else if (cam.same) verdict = `<b class="verdict warn">Same camera model</b> There are no serial numbers to compare, so these could be from the same phone or just the same model.`;
  else verdict = `<b class="verdict good">Nothing links them</b> The photos share no identifying details.`;
  $("#cmpOut").innerHTML = `<p class="cmpv">${verdict}</p><table class="files cmp"><thead><tr><th></th><th>${esc(a.file.name)}</th><th>${esc(b.file.name)}</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="k">${r.k}</td><td>${esc(r.x) || '<span class="dim">none</span>'}</td><td>${esc(r.y) || '<span class="dim">none</span>'}</td><td>${r.same ? '<span class="verdict bad">match</span>' : ""}</td></tr>`).join("")}</tbody></table>
    <p class="small">Removing <b>Serial numbers</b> with Unpinned breaks this link.</p>`;
}
async function setPair(i, f) { try { pair[i] = await analyze(f); } catch { pair[i] = null; } renderCompare(); }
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
