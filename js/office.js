// Word, Excel and PowerPoint files (.docx/.xlsx/.pptx) are ZIP packages of XML parts.
// Only the parts that hold the chosen metadata are rewritten; every other part is copied as-is.
import { readZip, entryText, entryData, makeZip } from "./zip.js";
import { readSegments, parseExif, allEntries, buildClean } from "./jpeg.js";
import { revealingName } from "./analyze.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const parse = t => new DOMParser().parseFromString(t, "application/xml");
const serialize = d => DECL + new XMLSerializer().serializeToString(d).replace(/^<\?xml[^>]*>\s*/, "");
const enc = new TextEncoder();
const APP = { docx: ["Word", "document"], xlsx: ["Excel", "spreadsheet"], pptx: ["PowerPoint", "presentation"] };

function tag(doc, local) { const el = [...doc.getElementsByTagName("*")].find(e => e.localName === local); return el ? el.textContent.trim() : ""; }
function dropTags(doc, locals) { for (const el of [...doc.getElementsByTagName("*")]) if (locals.includes(el.localName)) el.remove(); }
const fmtDate = s => s ? s.replace("T", " ").replace(/:\d\dZ$/, "").replace(/Z$/, "") : "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

export async function open(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = readZip(bytes), byName = new Map(entries.map(e => [e.name, e]));
  const ext = (/\.(docx|xlsx|pptx)[a-z]?$/i.exec(file.name)?.[1] || "docx").toLowerCase();
  const [appName, noun] = APP[ext];
  const xml = async n => byName.has(n) ? parse(await entryText(byName.get(n))) : null;
  const core = await xml("docProps/core.xml"), app = await xml("docProps/app.xml");
  const c = k => core ? tag(core, k) : "", a = k => app ? tag(app, k) : "";
  const items = [];
  const add = (id, o) => items.push({ id, def: "remove", modes: ["remove", "keep"], risk: "mid", ...o });

  const people = [c("creator"), c("lastModifiedBy")].filter(Boolean);
  if (people.length) add("owner", { group: "Personal", label: "Author / last editor", level: "person",
    text: { v: [...new Set(people)].join(" · ") }, says: `who wrote and last edited it (${[...new Set(people)].join(", ")})` });
  const org = [a("Company"), a("Manager")].filter(Boolean);
  if (org.length) add("company", { group: "Personal", label: "Company / manager", level: "person", text: { v: org.join(" · ") }, says: `the company (${org.join(", ")})` });
  const desc = ["title", "subject", "keywords", "description", "category", "contentStatus"].map(c).filter(Boolean);
  if (desc.length) add("description", { group: "Personal", label: "Title / subject", level: "device", text: { v: desc.join(" · ").slice(0, 200) }, says: `a title or description (“${desc[0]}”)` });

  // Word: comments, tracked changes, editing session IDs
  let comments = 0, commentAuthors = [], changes = null, rsid = false;
  const docXml = ext === "docx" ? await entryText(byName.get("word/document.xml")) : "";
  if (ext === "docx") {
    const cx = await xml("word/comments.xml");
    if (cx) { const cs = [...cx.getElementsByTagNameNS(W, "comment")]; comments = cs.length; commentAuthors = [...new Set(cs.map(x => x.getAttributeNS(W, "author") || x.getAttribute("w:author")).filter(Boolean))]; }
    const d = parse(docXml), ins = d.getElementsByTagNameNS(W, "ins"), del = d.getElementsByTagNameNS(W, "del");
    if (ins.length || del.length) {
      const deleted = [...d.getElementsByTagNameNS(W, "delText")].map(t => t.textContent).join("").trim();
      const who = [...new Set([...ins, ...del].map(x => x.getAttributeNS(W, "author") || x.getAttribute("w:author")).filter(Boolean))];
      changes = { ins: ins.length, del: del.length, deleted, who };
    }
    rsid = /w:rsid/.test(docXml);
  } else {
    comments = entries.filter(e => /^(xl\/comments[^/]*\.xml|xl\/comments\/.+\.xml|xl\/threadedComments\/.+\.xml|ppt\/comments\/.+\.xml)$/.test(e.name)).length;
  }
  if (changes) add("changes", { group: "Personal", label: "Tracked changes", level: "content", modes: ["accept", "keep"], def: "accept",
    text: { v: `${plural(changes.ins, "insertion")}, ${plural(changes.del, "deletion")}${changes.who.length ? ` by ${changes.who.join(", ")}` : ""}`,
      n: changes.deleted ? `Deleted text still in the file: “${changes.deleted.slice(0, 140)}${changes.deleted.length > 140 ? "…" : ""}”` : "Edits are still recorded with who made them.", risk: !!changes.deleted,
      modeNote: { accept: "All changes are accepted, as if you clicked Accept All in Word. Deleted text is gone." } },
    says: `tracked changes${changes.who.length ? ` by ${changes.who.join(", ")}` : ""}${changes.deleted ? ", including deleted text" : ""}` });
  if (comments) add("comments", { group: "Personal", label: "Comments", level: commentAuthors.length ? "person" : "content",
    modes: ext === "docx" ? ["remove", "keep"] : ["keep"], def: ext === "docx" ? "remove" : "keep",
    text: { v: `${plural(comments, ext === "docx" ? "comment" : "comment file")}${commentAuthors.length ? ` by ${commentAuthors.join(", ")}` : ""}`,
      n: ext === "docx" ? "" : `Unpinned can't remove ${appName} comments yet. Delete them in ${appName} before sharing.` },
    says: `${ext === "docx" ? plural(comments, "comment") : "comments"}${commentAuthors.length ? ` by ${commentAuthors.join(", ")}` : ""}` });
  const custom = byName.get("docProps/custom.xml");
  if (custom) { const cd = parse(await entryText(custom)); const props = [...cd.getElementsByTagName("*")].filter(e => e.localName === "property").map(p => `${p.getAttribute("name")}: ${p.textContent.trim()}`);
    add("otherapp", { group: "Personal", label: "Custom properties", level: "person", text: { v: props.join(" · ").slice(0, 200), n: "Extra fields often added by company templates or document systems." }, says: "custom properties added by a company template or app" }); }

  // embedded photos with their own metadata
  const media = entries.filter(e => /\/media\/[^/]+\.jpe?g$/i.test(e.name));
  let withMeta = 0, withGps = 0;
  for (const m of media) {
    try {
      const segs = readSegments((await entryData(m)).slice().buffer), ex = segs.find(s => s.kind === "exif");
      if (ex || segs.some(s => ["xmp", "iptc", "comment"].includes(s.kind))) withMeta++;
      if (ex && allEntries(parseExif(ex).ifd0).some(e => e.ifd === "gps" && (e.tag === 2 || e.tag === 4))) withGps++;
      m.segs = segs;
    } catch {}
  }
  if (withMeta) add("photos", { group: withGps ? "Location" : "Device", label: "Photos inside", level: withGps ? "location" : "device", risk: withGps ? "high" : "mid",
    text: { v: `${plural(withMeta, "photo")} with hidden data${withGps ? `, ${withGps} with a GPS position` : ""}`, n: "Pictures pasted into the file keep their own metadata. Removing it doesn't change how they look.", risk: !!withGps },
    says: withGps ? `the GPS position of ${plural(withGps, "photo")} inside it` : "hidden data in the photos inside it" });

  const soft = [a("Application") && `${a("Application")}${a("AppVersion") ? " " + a("AppVersion") : ""}`, a("Template")].filter(Boolean);
  if (soft.length) add("software", { group: "Device", label: "Software / template", level: "device",
    text: { v: soft.join(" · "), n: /[\\/]/.test(a("Template")) ? "The template path can include your computer's user name." : "" }, says: `the software used (${soft[0]})` });
  if (rsid) add("serial", { group: "Device", label: "Editing session IDs", level: "device", text: { v: "Present", n: "Word marks each editing session with an ID. They can show that two documents were edited on the same computer." }, says: "editing session IDs that can link it to other documents" });
  const thumb = entries.find(e => /^docProps\/thumbnail\./i.test(e.name));
  if (thumb) add("thumbnail", { group: "Device", label: "Preview image", level: "device", text: { v: "Present", n: "A small picture of the first page, saved when the file was made." }, says: "a preview picture of the first page" });

  const hist = [c("revision") && `revision ${c("revision")}`, +a("TotalTime") ? `${+a("TotalTime") < 60 ? a("TotalTime") + " min" : Math.round(a("TotalTime") / 6) / 10 + " h"} of editing` : ""].filter(Boolean);
  if (hist.length) add("history", { group: "Time", label: "Editing history", level: "time", text: { v: hist.join(" · ") }, says: hist.join(" and ") });
  const dates = [c("created") && `created ${fmtDate(c("created"))}`, c("modified") && `modified ${fmtDate(c("modified"))}`, c("lastPrinted") && `printed ${fmtDate(c("lastPrinted"))}`].filter(Boolean);
  if (dates.length) add("datetime", { group: "Time", label: "Dates", def: "keep", level: "time", text: { v: dates.join(" · ") }, says: `when it was ${dates.join(", ")}` });

  return {
    type: "office", kind: "document", ext, noun, file, items, facts: { serials: [] }, appName,
    nameReveals: revealingName(file.name), rename: false, summary: `${appName} ${noun} · ${entries.length} parts`,
    async build() {
      const off = new Set(items.filter(i => i.choice === "remove" || i.choice === "accept").map(i => i.id));
      if (!off.size) return new Blob([bytes], { type: file.type || "application/octet-stream" });
      const removeParts = new Set(), changed = new Map();
      const edit = async (name, fn) => { const e = byName.get(name); if (!e) return; const cur = changed.has(name) ? changed.get(name) : await entryText(e); const next = fn(cur); if (next !== cur) changed.set(name, next); };
      const editXml = (name, fn) => edit(name, t => { const d = parse(t), before = new XMLSerializer().serializeToString(d); fn(d); const after = new XMLSerializer().serializeToString(d); return after === before ? t : serialize(d); });
      if (core) await editXml("docProps/core.xml", d => {
        if (off.has("owner")) dropTags(d, ["creator", "lastModifiedBy"]);
        if (off.has("description")) dropTags(d, ["title", "subject", "keywords", "description", "category", "contentStatus"]);
        if (off.has("datetime")) dropTags(d, ["created", "modified", "lastPrinted"]);
        if (off.has("history")) dropTags(d, ["revision"]);
      });
      if (app) await editXml("docProps/app.xml", d => {
        if (off.has("company")) dropTags(d, ["Company", "Manager"]);
        if (off.has("software")) dropTags(d, ["Application", "AppVersion", "Template"]);
        if (off.has("history")) dropTags(d, ["TotalTime"]);
      });
      if (off.has("otherapp")) removeParts.add("docProps/custom.xml");
      if (off.has("thumbnail")) removeParts.add(thumb.name);
      const wordParts = entries.map(e => e.name).filter(n => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));
      if (off.has("changes")) for (const n of wordParts) await editXml(n, acceptChanges);
      if (off.has("comments") && ext === "docx") {
        for (const n of wordParts) await editXml(n, d => {
          for (const el of [...d.getElementsByTagNameNS(W, "commentReference")]) (el.closest?.("r") || el.parentNode).remove();
          for (const k of ["commentRangeStart", "commentRangeEnd"]) for (const el of [...d.getElementsByTagNameNS(W, k)]) el.remove();
        });
        for (const e of entries) if (/^word\/(comments\w*|people)\.xml$/.test(e.name)) removeParts.add(e.name);
      }
      if (off.has("serial")) for (const e of entries) if (/^word\/.*\.xml$/.test(e.name)) await edit(e.name, t => t.replace(/\s+w:rsid[A-Za-z]*="[0-9A-Fa-f]+"/g, "").replace(/<w:rsids>[\s\S]*?<\/w:rsids>/, ""));
      if (off.has("photos")) for (const m of media) if (m.segs) {
        const ex = m.segs.find(s => s.kind === "exif"), p = ex ? parseExif(ex) : null;
        const clean = buildClean(m.segs, p, e => e.tag === 0x112 && e.ifd === "0", false, () => true);
        changed.set(m.name, new Uint8Array(await clean.arrayBuffer()));
      }
      // drop references to removed parts
      if (removeParts.size) {
        for (const e of entries) if (/\.rels$/.test(e.name)) await edit(e.name, t => t.replace(/<Relationship\b[^>]*\/>/g, r => {
          const target = /Target="([^"]+)"/.exec(r)?.[1] || "", base = e.name.replace(/_rels\/[^/]*\.rels$/, "");
          const full = target.startsWith("/") ? target.slice(1) : (base + target).replace(/[^/]+\/\.\.\//g, "");
          return removeParts.has(full) ? "" : r;
        }));
        await edit("[Content_Types].xml", t => t.replace(/<Override\b[^>]*\/>/g, o => removeParts.has((/PartName="\/([^"]+)"/.exec(o) || [])[1]) ? "" : o));
      }
      const out = entries.filter(e => !removeParts.has(e.name)).map(e => {
        if (!changed.has(e.name)) return e;
        const v = changed.get(e.name);
        return { name: e.name, data: typeof v === "string" ? enc.encode(v) : v, changed: true };
      });
      this.changedParts = [...changed.keys()].filter(n => !removeParts.has(n)).length; this.removedParts = removeParts.size;
      return new Blob([await makeZip(out, true)], { type: file.type || "application/octet-stream" });
    },
    async verify(blob) {
      const after = readZip(new Uint8Array(await blob.arrayBuffer()));
      const same = after.filter(e => { const o = byName.get(e.name); return o && o.raw.length === e.raw.length && o.crc === e.crc; }).length;
      return { ok: true, html: `${same} of ${entries.length} parts are byte-for-byte identical. ${this.changedParts || 0} metadata part${this.changedParts === 1 ? " was" : "s were"} rewritten${this.removedParts ? ` and ${this.removedParts} removed` : ""}.` };
    },
  };
}

function acceptChanges(d) {
  const all = local => [...d.getElementsByTagNameNS(W, local)];
  for (const k of ["del", "moveFrom", "rPrChange", "pPrChange", "sectPrChange", "tblPrChange", "tcPrChange", "trPrChange", "tblGridChange", "numberingChange", "moveFromRangeStart", "moveFromRangeEnd", "moveToRangeStart", "moveToRangeEnd"]) for (const el of all(k)) el.remove();
  for (const k of ["ins", "moveTo"]) for (const el of all(k)) { while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el); el.remove(); }
}
