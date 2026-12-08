// Detects the file type and hands it to the right format handler.
// Every handler returns a "doc" with the same shape, so the screens work for all types:
//   { type, kind: "image"|"video"|"document", file, items, build(): Promise<Blob>,
//     verify(blob): Promise<{ok, html}>, story(after): {text, level}, ext }
import * as jpeg from "./analyze.js";

const SEVERITY = ["safe", "time", "device", "area", "content", "visible", "person", "location"];
export const worse = (a, b) => SEVERITY.indexOf(a) >= SEVERITY.indexOf(b) ? a : b;

export async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const s = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return "jpeg";
  if (s.startsWith("\x89PNG")) return "png";
  if (s.startsWith("%PDF")) return "pdf";
  if (s.startsWith("PK\x03\x04") && /\.(docx|xlsx|pptx|docm|xlsm|pptm)$/i.test(file.name)) return "office";
  if (s.slice(4, 8) === "ftyp" && /^(heic|heix|heim|heis|mif1|msf1|avif|avis)$/.test(s.slice(8, 12))) return "heic";
  if (s.slice(4, 8) === "ftyp" || ["moov", "mdat", "wide", "free"].includes(s.slice(4, 8))) return "video";
  return null;
}

export const ACCEPT = "image/jpeg,image/png,image/heic,image/heif,image/avif,.heic,.heif,.avif,application/pdf,video/mp4,video/quicktime,.jpg,.jpeg,.png,.pdf,.docx,.xlsx,.pptx,.mp4,.mov,.m4v";

export async function open(file) {
  const type = await sniff(file);
  if (!type) throw new Error("This file type isn't supported. Unpinned handles JPEG, PNG and HEIC images, PDFs, Word, Excel and PowerPoint files, and MP4/MOV videos.");
  if (type === "jpeg") return openJpeg(file);
  const mod = await import({ heic: "./heic.js", png: "./png.js", pdf: "./pdf.js", office: "./office.js", video: "./video.js" }[type]);
  const doc = await mod.open(file);
  doc.story ||= after => genericStory(doc, after);
  return doc;
}

async function openJpeg(file) {
  const d = await jpeg.analyze(file);
  return Object.assign(d, {
    type: "jpeg", kind: "image", ext: "jpg", noun: "photo",
    build: async () => jpeg.build(d),
    verify: async blob => ({ ok: await jpeg.verify(d, blob) }),
    story: after => jpeg.story(d, after),
  });
}

// Items describe what they reveal with `says` (a phrase) and `level`.
export function genericStory(doc, after) {
  let level = "safe";
  const kept = doc.items.filter(i => !["remove", "accept"].includes(after ? i.choice : "keep") && i.says);
  const parts = kept.map(i => { level = worse(level, (after && i.choice !== "keep" && i.levelReduced) || i.level || "device"); return typeof i.says === "function" ? i.says(after ? i.choice : "keep") : i.says; }).filter(Boolean);
  if (doc.nameReveals && (!after || !doc.rename)) parts.push("the date in the file name");
  const text = parts.length
    ? `Someone with this ${doc.noun} can see ${parts.length > 1 ? parts.slice(0, -1).join("; ") + "; and " + parts.at(-1) : parts[0]}.`
    : `Nothing personal. ${after ? "The cleaned copy" : "This file"} carries no details about you.`;
  return { text, level };
}

export function outName(doc, n) {
  if (doc.rename) return `${doc.noun}${n ? "-" + n : ""}.${doc.ext}`;
  const m = /^(.*?)(\.[^.]+)?$/.exec(doc.file.name);
  return `${m[1]}-clean${m[2] || "." + doc.ext}`;
}

export async function sha256(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...h].map(x => x.toString(16).padStart(2, "0")).join("");
}
export const short = h => `${h.slice(0, 6)}…${h.slice(-6)}`;
export const latin1 = new TextDecoder("latin1");
