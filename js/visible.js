// Looks at the picture itself (not the metadata) for things that identify people:
// faces, readable text such as emails and phone numbers, ID numbers, number plates and QR codes.
// The detection runs on this device; the picture is never sent anywhere.
// Detection libraries are loaded from the jsDelivr CDN, pinned to exact versions, only when a check is asked for.
const CDN = "https://cdn.jsdelivr.net/npm/";
const TESS = CDN + "tesseract.js@7.0.0/dist/", MP = CDN + "@mediapipe/tasks-vision@1.3.0/";

// ---------- text patterns ----------
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const verhoeff = s => [...s].reverse().reduce((c, x, i) => D[c][P[i % 8][+x]], 0) === 0;
const luhn = s => [...s].reverse().reduce((t, x, i) => { let n = +x; if (i % 2) { n *= 2; if (n > 9) n -= 9; } return t + n; }, 0) % 10 === 0;
const digits = s => s.replace(/\D/g, "");

// Order matters: earlier patterns claim their characters first.
export const PATTERNS = [
  { kind: "email", label: "Email address", re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { kind: "card", label: "Card number", re: /\b\d(?:[ -]?\d){12,18}\b/g, ok: m => luhn(digits(m)) },
  { kind: "aadhaar", label: "Aadhaar number", re: /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, ok: m => /^[2-9]/.test(m) && verhoeff(digits(m)) },
  { kind: "pan", label: "PAN number", re: /\b[A-Z]{5}\d{4}[A-Z]\b/g },
  { kind: "plate", label: "Number plate", re: /\b[A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{4}\b/g },
  { kind: "phone", label: "Phone number", re: /(?:\+\d{1,3}[ .-]?)?\(?\d[\d ().-]{7,}\d/g, ok: m => { const n = digits(m).length; return n >= 10 && n <= 13; } },
  { kind: "dob", label: "Date of birth", re: /\b(?:DOB|D\.O\.B|Date of Birth|Birth)\b[^A-Za-z]{0,4}[\d/.-]{8,10}/gi },
  { kind: "url", label: "Web address", re: /\b(?:https?:\/\/|www\.)[^\s]+/gi, off: true },
];
const ID_WORDS = /\b(government of india|aadhaar|income tax department|permanent account number|passport|republic of|driving licen[cs]e|identity card|voter|election commission|date of birth|national id)\b/i;

// Finds sensitive strings in OCR lines. lines: [{text, words:[{text, bbox:{x0,y0,x1,y1}}]}]
export function matchText(lines) {
  const out = [];
  let idHint = null;
  for (const line of lines) {
    let s = "", spans = [];
    for (const w of line.words) { const t = w.text.trim(); if (!t) continue; if (s) s += " "; spans.push([s.length, s.length + t.length, w.bbox]); s += t; }
    if (!idHint && ID_WORDS.test(s)) idHint = s.match(ID_WORDS)[0];
    const taken = [];
    for (const p of PATTERNS) {
      for (const m of s.matchAll(p.re)) {
        const a = m.index, b = a + m[0].length;
        if (taken.some(([x, y]) => a < y && b > x) || (p.ok && !p.ok(m[0]))) continue;
        taken.push([a, b]);
        const bb = spans.filter(([x, y]) => x < b && y > a).map(z => z[2]);
        if (!bb.length) continue;
        const box = { x: Math.min(...bb.map(q => q.x0)), y: Math.min(...bb.map(q => q.y0)) };
        box.w = Math.max(...bb.map(q => q.x1)) - box.x; box.h = Math.max(...bb.map(q => q.y1)) - box.y;
        out.push({ kind: p.kind, label: p.label, text: m[0], box, on: !p.off });
      }
    }
  }
  return { found: out, idHint };
}

// ---------- loaders ----------
let tess, faces, qr;
async function ocrWorker() {
  if (tess) return tess;
  const T = (await import(TESS + "tesseract.esm.min.js")).default;
  tess = await T.createWorker("eng", 1, { workerPath: TESS + "worker.min.js", corePath: CDN + "tesseract.js-core@7.0.0/", langPath: CDN + "@tesseract.js-data/eng@1.0.0/4.0.0_best_int/", gzip: true });
  return tess;
}
async function faceDetector() {
  if (faces) return faces;
  const { FilesetResolver, FaceDetector } = await import(MP + "vision_bundle.mjs");
  const fs = await FilesetResolver.forVisionTasks(MP + "wasm");
  faces = await FaceDetector.createFromOptions(fs, { baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite", delegate: "CPU" }, runningMode: "IMAGE", minDetectionConfidence: 0.5 });
  return faces;
}
function loadQR() {
  return qr ||= new Promise((res, rej) => { const s = document.createElement("script"); s.src = CDN + "jsqr@1.4.0/dist/jsQR.js"; s.onload = () => res(window.jsQR); s.onerror = rej; document.head.append(s); });
}

// ---------- the check ----------
// bmp: upright ImageBitmap. Returns {found, idHint}. Boxes are in the bitmap's pixels.
export async function scan(bmp, step = () => {}) {
  const W = bmp.width, H = bmp.height, found = [];
  const canvas = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
  const full = canvas(W, H), g = full.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0);

  step("Looking for QR codes");
  try {
    const jsQR = await loadQR(), data = g.getImageData(0, 0, W, H);
    for (let i = 0; i < 6; i++) {
      const r = jsQR(data.data, W, H, { inversionAttempts: "attemptBoth" });
      if (!r) break;
      const L = r.location, xs = [L.topLeftCorner, L.topRightCorner, L.bottomLeftCorner, L.bottomRightCorner];
      const x = Math.min(...xs.map(p => p.x)), y = Math.min(...xs.map(p => p.y)), w = Math.max(...xs.map(p => p.x)) - x, h = Math.max(...xs.map(p => p.y)) - y;
      const pad = Math.max(w, h) * 0.12, box = clip({ x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad }, W, H);
      found.push({ kind: "qr", label: "QR code", text: r.data.slice(0, 120) || "(no readable text)", box, on: true });
      for (let yy = Math.floor(box.y); yy < box.y + box.h; yy++) data.data.fill(255, (yy * W + Math.floor(box.x)) * 4, (yy * W + Math.floor(box.x + box.w)) * 4);
    }
  } catch (e) { console.warn("QR check failed", e); }

  step("Looking for faces");
  try {
    const fd = await faceDetector();
    // The short-range model works on a 128 px input; large photos are checked in tiles as well, to find small faces.
    const seen = [];
    const run = (sx, sy, sw, sh) => {
      const c = canvas(Math.round(sw * Math.min(1, 1024 / Math.max(sw, sh))), Math.round(sh * Math.min(1, 1024 / Math.max(sw, sh))));
      c.getContext("2d").drawImage(full, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const k = sw / c.width;
      for (const det of fd.detect(c).detections) {
        const b = det.boundingBox, box = { x: sx + b.originX * k, y: sy + b.originY * k, w: b.width * k, h: b.height * k };
        if (!seen.some(s => overlap(s, box) > 0.3)) seen.push(box);
      }
    };
    run(0, 0, W, H);
    const t = Math.round(Math.min(W, H) / 2);
    if (t > 300) for (let y = 0; y < H; y += t * 0.75) for (let x = 0; x < W; x += t * 0.75) run(Math.min(x, W - t), Math.min(y, H - t), t, t);
    seen.forEach((b, i) => { const p = b.w * 0.2; found.push({ kind: "face", label: "Face", text: seen.length > 1 ? `Face ${i + 1}` : "A face", box: clip({ x: b.x - p, y: b.y - p * 1.6, w: b.w + 2 * p, h: b.h + 2.4 * p }, W, H), on: true }); });
  } catch (e) { console.warn("Face check failed", e); }

  step("Reading text in the picture");
  let idHint = null;
  try {
    const w = await ocrWorker();
    const s = Math.min(1, 3000 / Math.max(W, H)), c = s < 1 ? canvas(Math.round(W * s), Math.round(H * s)) : full;
    if (s < 1) c.getContext("2d").drawImage(full, 0, 0, c.width, c.height);
    const { data } = await w.recognize(c, {}, { blocks: true, text: false });
    const lines = (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)).map(l => ({ text: l.text, words: l.words.map(x => ({ text: x.text, bbox: { x0: x.bbox.x0 / s, y0: x.bbox.y0 / s, x1: x.bbox.x1 / s, y1: x.bbox.y1 / s } })) }));
    const r = matchText(lines);
    idHint = r.idHint;
    for (const f of r.found) { const p = f.box.h * 0.25; f.box = clip({ x: f.box.x - p, y: f.box.y - p, w: f.box.w + 2 * p, h: f.box.h + 2 * p }, W, H); found.push(f); }
  } catch (e) { console.warn("Text check failed", e); }
  return { found, idHint, width: W, height: H };
}

function clip(b, W, H) { const x = Math.max(0, b.x), y = Math.max(0, b.y); return { x, y, w: Math.min(W, b.x + b.w) - x, h: Math.min(H, b.y + b.h) - y }; }
function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / Math.min(a.w * a.h, b.w * b.h) : 0;
}

// ---------- hiding ----------
// Text is covered with a solid box (blurred text can sometimes be read back). Faces and QR codes are
// pixelated with blocks large enough that the detail cannot be recovered.
export function redact(ctx, boxes) {
  for (const { box: b, kind } of boxes) {
    const x = Math.floor(b.x), y = Math.floor(b.y), w = Math.ceil(b.w), h = Math.ceil(b.h);
    if (w < 1 || h < 1) continue;
    if (!["face", "qr", "area"].includes(kind)) { ctx.fillStyle = "#111"; ctx.fillRect(x, y, w, h); continue; }
    const n = Math.max(6, Math.round(Math.max(w, h) / (kind === "qr" ? 5 : 7)));
    const src = ctx.getImageData(x, y, w, h), d = src.data;
    for (let by = 0; by < h; by += n) for (let bx = 0; bx < w; bx += n) {
      let r = 0, g = 0, bl = 0, c = 0;
      for (let yy = by; yy < Math.min(h, by + n); yy++) for (let xx = bx; xx < Math.min(w, bx + n); xx++) { const i = (yy * w + xx) * 4; r += d[i]; g += d[i + 1]; bl += d[i + 2]; c++; }
      r /= c; g /= c; bl /= c;
      for (let yy = by; yy < Math.min(h, by + n); yy++) for (let xx = bx; xx < Math.min(w, bx + n); xx++) { const i = (yy * w + xx) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = bl; }
    }
    ctx.putImageData(src, x, y);
  }
}

// Re-saves the picture with the chosen areas hidden. Pixels come from the original; `clean` is the metadata-cleaned file, whose
// remaining metadata is carried over. Pixels are written upright, so the orientation tag is set to normal.
export async function hideAreas(orig, clean, type, boxes) {
  const bmp = await createImageBitmap(orig); // upright: applies the orientation tag
  const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext("2d", { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
  redact(ctx, boxes);
  if (type === "png") return new Promise(r => c.toBlob(r, "image/png"));
  const enc = new Uint8Array(await (await new Promise(r => c.toBlob(r, "image/jpeg", 0.95))).arrayBuffer());
  const src = new Uint8Array(await clean.arrayBuffer());
  return new Blob([enc.subarray(0, 2), ...appSegments(src), afterApp(enc)], { type: "image/jpeg" });
}
// APP1..APP15 segments (EXIF, XMP, ICC colour profile…) from a JPEG, with orientation set to 1.
function appSegments(b) {
  const out = [];
  for (let p = 2; p + 4 < b.length && b[p] === 0xff;) {
    const m = b[p + 1], len = (b[p + 2] << 8) | b[p + 3];
    if (m === 0xda) break;
    if (m >= 0xe1 && m <= 0xef) { const s = b.slice(p, p + 2 + len); if (m === 0xe1) uprightExif(s); out.push(s); }
    p += 2 + len;
  }
  return out;
}
function afterApp(b) { // skips the encoder's own APP0 (JFIF) header
  let p = 2;
  while (b[p] === 0xff && b[p + 1] >= 0xe0 && b[p + 1] <= 0xef) p += 2 + ((b[p + 2] << 8) | b[p + 3]);
  return b.subarray(p);
}
function uprightExif(s) {
  if (String.fromCharCode(...s.subarray(4, 8)) !== "Exif") return;
  const t = 10, le = s[t] === 0x49, dv = new DataView(s.buffer, s.byteOffset);
  const u16 = o => dv.getUint16(o, le), ifd = t + dv.getUint32(t + 4, le);
  if (ifd + 2 > s.length) return;
  for (let i = 0, n = u16(ifd); i < n; i++) { const e = ifd + 2 + i * 12; if (e + 12 <= s.length && u16(e) === 0x112) dv.setUint16(e + 8, 1, le); }
}
