// PDF: document properties, XMP, document ID, comments, attachments, scripts and earlier saved versions.
// Page content is never changed; the page fingerprints before and after prove it.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFString, PDFHexString } from "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
import { sha256, short, latin1 } from "./files.js";
import { concat } from "./png.js";
import { revealingName } from "./analyze.js";

const N = s => PDFName.of(s);
const txt = v => (v instanceof PDFString || v instanceof PDFHexString) ? v.decodeText() : v instanceof PDFName ? v.decodeText() : v ? String(v) : "";
const COMMENT_TYPES = new Set(["Text", "FreeText", "Highlight", "Underline", "StrikeOut", "Squiggly", "Caret", "Ink", "Square", "Circle", "Line", "Polygon", "PolyLine", "Stamp", "Popup", "Sound", "FileAttachment", "Redact"]);

async function load(bytes) {
  return PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false });
}
function pdfDate(s) {
  const m = /D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s || ""); if (!m) return s;
  return `${m[1]}-${m[2] || "01"}-${m[3] || "01"}${m[4] ? ` ${m[4]}:${m[5] || "00"}` : ""}`;
}
function annots(doc) {
  const out = [];
  doc.getPages().forEach((p, pi) => {
    const arr = p.node.lookup(N("Annots"));
    if (!(arr instanceof PDFArray)) return;
    arr.asArray().forEach(ref => {
      const a = doc.context.lookup(ref);
      if (!(a instanceof PDFDict)) return;
      const sub = txt(a.get(N("Subtype")));
      if (COMMENT_TYPES.has(sub)) out.push({ page: p, ref, sub, author: txt(a.lookup(N("T"))), text: txt(a.lookup(N("Contents"))), pi });
    });
  });
  return out;
}
function nameTree(doc, key) {
  const names = doc.catalog.lookup(N("Names"));
  const root = names instanceof PDFDict ? names.lookup(N(key)) : null, out = [];
  const walk = node => {
    if (!(node instanceof PDFDict)) return;
    const arr = node.lookup(N("Names"));
    if (arr instanceof PDFArray) for (let i = 0; i < arr.size(); i += 2) out.push(txt(arr.lookup(i)));
    const kids = node.lookup(N("Kids")); if (kids instanceof PDFArray) kids.asArray().forEach(k => walk(doc.context.lookup(k)));
  };
  walk(root);
  return out;
}
async function pageFingerprint(doc) {
  const parts = [];
  for (const p of doc.getPages()) {
    const c = p.node.lookup(N("Contents"));
    if (c instanceof PDFStream) parts.push(c.getContents());
    else if (c instanceof PDFArray) for (const r of c.asArray()) { const s = doc.context.lookup(r); if (s instanceof PDFStream) parts.push(s.getContents()); }
  }
  return { hash: await sha256(concat(parts)), pages: doc.getPageCount() };
}
// Remove objects that nothing points to any more (leftovers of earlier versions and deleted content).
function prune(doc) {
  const ctx = doc.context, seen = new Set();
  const visit = o => {
    if (o instanceof PDFRef) { const k = o.tag; if (seen.has(k)) return; seen.add(k); visit(ctx.lookup(o)); }
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) visit(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) visit(v);
    else if (o instanceof PDFStream) visit(o.dict);
  };
  visit(ctx.trailerInfo.Root); visit(ctx.trailerInfo.Info);
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) { ctx.delete(ref); removed++; }
  return removed;
}

export async function open(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const raw = latin1.decode(bytes);
  if (/\/Encrypt\s/.test(raw.slice(-4096)) || /\/Encrypt\s*\d+\s+\d+\s+R/.test(raw)) throw new Error("Password-protected PDFs aren't supported.");
  const doc = await load(bytes);
  const info = doc.getInfoDict(), get = k => txt(info.lookup(N(k)));
  const STD = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate", "Trapped"];
  const custom = info.keys().map(k => k.decodeText()).filter(k => !STD.includes(k));
  const metaRef = doc.catalog.get(N("Metadata"));
  const xmp = metaRef ? latin1.decode(doc.context.lookup(metaRef)?.getContents?.() || new Uint8Array()) : "";
  const history = (xmp.match(/stEvt:action/g) || []).length;
  const id = doc.context.trailerInfo.ID;
  const revisions = (raw.match(/%%EOF/g) || []).length;
  const comments = annots(doc), authors = [...new Set(comments.map(c => c.author).filter(Boolean))];
  const files = nameTree(doc, "EmbeddedFiles"), scripts = nameTree(doc, "JavaScript");
  const openJs = /\/JavaScript/.test(raw) && !scripts.length;
  const items = [];
  const add = (id, o) => items.push({ id, def: "remove", modes: ["remove", "keep"], risk: "mid", ...o });
  if (get("Author")) add("owner", { group: "Personal", label: "Author", level: "person", text: { v: get("Author") }, says: `the author's name (“${get("Author")}”)` });
  const titleBits = ["Title", "Subject", "Keywords"].map(get).filter(Boolean);
  if (titleBits.length) add("description", { group: "Personal", label: "Title / subject", level: "device", text: { v: titleBits.join(" · ") }, says: `a title or subject (“${titleBits[0]}”)` });
  if (custom.length) add("otherapp", { group: "Personal", label: "Custom properties", level: "person", text: { v: custom.map(k => `${k}: ${get(k)}`).join(" · ").slice(0, 200), n: "Extra fields added by an app or company template." }, says: "custom properties added by an app" });
  if (comments.length) add("comments", { group: "Personal", label: "Comments", level: authors.length ? "person" : "content",
    text: { v: `${comments.length} comment${comments.length === 1 ? "" : "s"}${authors.length ? ` by ${authors.join(", ")}` : ""}`, n: comments.find(c => c.text)?.text ? `First one: “${comments.find(c => c.text).text.slice(0, 120)}”` : "Notes, highlights or drawings on the pages." },
    says: `${comments.length} comment${comments.length === 1 ? "" : "s"}${authors.length ? ` by ${authors.join(", ")}` : ""}` });
  if (files.length || comments.some(c => c.sub === "FileAttachment")) add("attachments", { group: "Personal", label: "Attached files", level: "content", text: { v: files.join(", ") || "Attached to a comment", n: "Files hidden inside the PDF." }, says: `attached files (${files.join(", ") || "in a comment"})` });
  if (get("Creator") || get("Producer")) add("software", { group: "Device", label: "Software", level: "device", text: { v: [get("Creator"), get("Producer")].filter(Boolean).join(" · ") }, says: `the software used (${get("Creator") || get("Producer")})` });
  if (id) add("serial", { group: "Device", label: "Document ID", level: "device", text: { v: "Present", n: "A unique ID that links this file to other copies and versions of the same document." }, says: "an ID linking it to other versions of the document" });
  if (xmp) add("xmp", { group: "Device", label: "XMP data", level: history ? "content" : "device", text: { v: history ? `Includes an edit history with ${history} step${history === 1 ? "" : "s"}` : "Present", n: "Detailed metadata added by the app that made the file." }, says: history ? "an edit history" : "extra metadata (XMP)" });
  if (scripts.length || openJs) add("scripts", { group: "Device", label: "Scripts", level: "device", text: { v: scripts.join(", ") || "Present", n: "Code that runs when the PDF opens. Rarely needed in a shared document." }, says: "scripts" });
  if (revisions > 1) add("versions", { group: "History", label: "Earlier versions", level: "content", text: { v: `Saved ${revisions} times`, n: "Each save was added on top of the last. Older versions, including text you deleted, can still be inside the file." }, says: `earlier saved versions (${revisions - 1}), which can include deleted text` });
  const dates = [get("CreationDate") && `created ${pdfDate(get("CreationDate"))}`, get("ModDate") && `modified ${pdfDate(get("ModDate"))}`].filter(Boolean);
  if (dates.length) add("datetime", { group: "Time", label: "Dates", def: "keep", level: "time", text: { v: dates.join(" · ") }, says: `when it was ${dates.join(" and ")}` });
  const fp = await pageFingerprint(doc);
  return {
    type: "pdf", kind: "document", ext: "pdf", noun: "document", file, items, pages: fp.pages, contentHash: fp.hash,
    nameReveals: revealingName(file.name), rename: false, facts: { serials: [] },
    summary: `PDF · ${fp.pages} page${fp.pages === 1 ? "" : "s"}`,
    async build() {
      const off = new Set(items.filter(i => i.choice === "remove").map(i => i.id));
      if (!off.size) return new Blob([bytes], { type: "application/pdf" });
      const d = await load(bytes), inf = d.getInfoDict();
      if (off.has("owner")) inf.delete(N("Author"));
      if (off.has("description")) ["Title", "Subject", "Keywords"].forEach(k => inf.delete(N(k)));
      if (off.has("software")) ["Creator", "Producer"].forEach(k => inf.delete(N(k)));
      if (off.has("datetime")) ["CreationDate", "ModDate"].forEach(k => inf.delete(N(k)));
      if (off.has("otherapp")) custom.forEach(k => inf.delete(N(k)));
      if (off.has("xmp")) d.catalog.delete(N("Metadata"));
      if (off.has("serial")) delete d.context.trailerInfo.ID;
      const names = d.catalog.lookup(N("Names"));
      if (off.has("attachments") && names instanceof PDFDict) names.delete(N("EmbeddedFiles"));
      if (off.has("scripts")) { if (names instanceof PDFDict) names.delete(N("JavaScript")); const oa = d.catalog.lookup(N("OpenAction")); if (oa instanceof PDFDict && txt(oa.get(N("S"))) === "JavaScript") d.catalog.delete(N("OpenAction")); d.catalog.delete(N("AA")); }
      if (off.has("comments") || off.has("attachments")) {
        for (const p of d.getPages()) {
          const arr = p.node.lookup(N("Annots")); if (!(arr instanceof PDFArray)) continue;
          const keep = arr.asArray().filter(r => { const a = d.context.lookup(r); const s = a instanceof PDFDict ? txt(a.get(N("Subtype"))) : ""; return !(off.has("comments") ? COMMENT_TYPES.has(s) : s === "FileAttachment"); });
          if (keep.length) p.node.set(N("Annots"), d.context.obj(keep)); else p.node.delete(N("Annots"));
        }
      }
      if (off.has("versions")) prune(d);
      return new Blob([await d.save({ useObjectStreams: false, updateFieldAppearances: false })], { type: "application/pdf" });
    },
    async verify(blob) {
      const after = await pageFingerprint(await load(new Uint8Array(await blob.arrayBuffer())));
      return { ok: after.hash === fp.hash && after.pages === fp.pages, a: fp.hash, b: after.hash,
        html: `${fp.pages} of ${fp.pages} pages have identical content. Only metadata${items.some(i => i.id === "comments" && i.choice === "remove") ? " and comments" : ""} changed.` };
    },
  };
}
