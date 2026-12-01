import JSZip from "jszip";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import * as XLSX from "xlsx";

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// ==========================================
// Word (.docx) Parser & Builder
// ==========================================

export async function parseDocxBytes(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const docFile = zip.file("word/document.xml");
  if (!docFile) {
    throw new Error("Invalid Word (.docx) archive: word/document.xml not found.");
  }
  const xml = await docFile.async("string");
  const paragraphs: string[] = [];
  const pMatches = xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g);
  for (const m of pMatches) {
    const block = m[0];
    const styleMatch = block.match(/<w:pStyle\s+w:val="([^"]+)"/);
    const style = styleMatch?.[1] ?? "";
    const textParts: string[] = [];
    const tMatches = block.matchAll(/<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/g);
    for (const t of tMatches) {
      textParts.push(unescapeXml(t[1]));
    }
    const line = textParts.join("");
    if (style === "Heading1" && line.trim()) {
      paragraphs.push(`# ${line}`);
    } else if (style === "Heading2" && line.trim()) {
      paragraphs.push(`## ${line}`);
    } else {
      paragraphs.push(line);
    }
  }
  return paragraphs.join("\n");
}

export async function buildDocxBytes(text: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );

  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );

  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>`,
  );

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const bodyXml = lines
    .map((line) => {
      if (line.startsWith("# ")) {
        return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(line.slice(2))}</w:t></w:r></w:p>`;
      }
      if (line.startsWith("## ")) {
        return `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(line.slice(3))}</w:t></w:r></w:p>`;
      }
      return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`;
    })
    .join("");

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}<w:sectPr/></w:body>
</w:document>`,
  );

  return zip.generateAsync({ type: "uint8array" });
}

// ==========================================
// Excel (.xlsx / .xls / .csv) Codec & Formula Eval
// ==========================================

export type WorkbookModel = {
  sheetNames: string[];
  sheets: Record<string, string[][]>;
};

export function parseSpreadsheetBytes(bytes: Uint8Array): WorkbookModel {
  const wb = XLSX.read(bytes, { type: "array" });
  const sheets: Record<string, string[][]> = {};
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: "" });
    const ref = ws["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 19, c: 9 } };
    const rows = Math.max(aoa.length, range.e.r + 1, 20);
    const cols = Math.max(
      aoa.reduce((acc, row) => Math.max(acc, row.length), 0),
      range.e.c + 1,
      10,
    );
    const grid: string[][] = [];
    for (let r = 0; r < rows; r++) {
      const rowArr: string[] = [];
      for (let c = 0; c < cols; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (cell?.f) {
          rowArr.push(`=${cell.f}`);
        } else if (cell?.v !== undefined && cell?.v !== null) {
          rowArr.push(String(cell.v));
        } else {
          rowArr.push(String(aoa[r]?.[c] ?? ""));
        }
      }
      grid.push(rowArr);
    }
    sheets[name] = grid;
  }
  if (wb.SheetNames.length === 0) {
    sheets["Sheet1"] = Array.from({ length: 20 }, () => Array(10).fill(""));
    return { sheetNames: ["Sheet1"], sheets };
  }
  return { sheetNames: wb.SheetNames, sheets };
}

export function buildSpreadsheetBytes(model: WorkbookModel): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const name of model.sheetNames) {
    const grid = model.sheets[name] ?? [[""]];
    const ws: XLSX.WorkSheet = {};
    let maxR = 0;
    let maxC = 0;
    for (let r = 0; r < grid.length; r++) {
      for (let c = 0; c < grid[r].length; c++) {
        const raw = grid[r][c] ?? "";
        if (raw === "") continue;
        maxR = Math.max(maxR, r);
        maxC = Math.max(maxC, c);
        const addr = XLSX.utils.encode_cell({ r, c });
        if (raw.startsWith("=")) {
          const val = Number(evalCellDisplay(raw, grid));
          ws[addr] = Number.isFinite(val)
            ? { t: "n", v: val, f: raw.slice(1) }
            : { t: "s", v: raw, f: raw.slice(1) };
        } else if (!Number.isNaN(Number(raw)) && raw.trim() !== "") {
          ws[addr] = { t: "n", v: Number(raw) };
        } else {
          ws[addr] = { t: "s", v: raw };
        }
      }
    }
    ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Uint8Array(out);
}

function resolveRangeNumbers(rangeExpr: string, grid: string[][]): number[] {
  const [startRef, endRef] = rangeExpr.split(":").map((s) => s.trim().toUpperCase());
  const nums: number[] = [];
  if (!startRef) return nums;
  const s = XLSX.utils.decode_cell(startRef);
  const e = endRef ? XLSX.utils.decode_cell(endRef) : s;
  for (let r = Math.min(s.r, e.r); r <= Math.max(s.r, e.r); r++) {
    for (let c = Math.min(s.c, e.c); c <= Math.max(s.c, e.c); c++) {
      const raw = grid[r]?.[c] ?? "";
      const val = Number(raw.startsWith("=") ? "0" : raw);
      if (raw.trim() !== "" && Number.isFinite(val)) nums.push(val);
    }
  }
  return nums;
}

export function evalCellDisplay(raw: string, grid: string[][]): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("=")) return raw;
  const expr = trimmed.slice(1).trim();
  const fnMatch = expr.match(/^([A-Z]+)\(([^)]+)\)$/i);
  if (fnMatch) {
    const fn = fnMatch[1].toUpperCase();
    const nums = resolveRangeNumbers(fnMatch[2], grid);
    if (nums.length === 0) return "0";
    if (fn === "SUM") return String(nums.reduce((a, b) => a + b, 0));
    if (fn === "AVERAGE" || fn === "AVG") {
      return String(Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4)));
    }
    if (fn === "MIN") return String(Math.min(...nums));
    if (fn === "MAX") return String(Math.max(...nums));
    if (fn === "COUNT") return String(nums.length);
    return raw;
  }
  const arith = expr.match(/^([A-Z]+\d+|\d+(?:\.\d+)?)\s*([+\-*/])\s*([A-Z]+\d+|\d+(?:\.\d+)?)$/i);
  if (arith) {
    const resolveOperand = (tok: string): number => {
      if (/^[A-Z]+\d+$/i.test(tok)) {
        const pos = XLSX.utils.decode_cell(tok.toUpperCase());
        const cellVal = grid[pos.r]?.[pos.c] ?? "";
        const evaluated = cellVal.startsWith("=") ? evalCellDisplay(cellVal, grid) : cellVal;
        const n = Number(evaluated);
        return Number.isFinite(n) ? n : 0;
      }
      const n = Number(tok);
      return Number.isFinite(n) ? n : 0;
    };
    const lhs = resolveOperand(arith[1]);
    const rhs = resolveOperand(arith[3]);
    let res = 0;
    if (arith[2] === "+") res = lhs + rhs;
    else if (arith[2] === "-") res = lhs - rhs;
    else if (arith[2] === "*") res = lhs * rhs;
    else if (arith[2] === "/") res = rhs === 0 ? 0 : lhs / rhs;
    return String(Number(res.toFixed(4)));
  }
  return raw;
}

// ==========================================
// PowerPoint (.pptx) Codec
// ==========================================

export type SlideItem = {
  title: string;
  body: string;
};

export async function parsePptxBytes(bytes: Uint8Array): Promise<SlideItem[]> {
  const zip = await JSZip.loadAsync(bytes);
  const slideNames = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });
  if (slideNames.length === 0) {
    return [{ title: "Presentation Slide 1", body: "Click to edit slide text." }];
  }
  const slides: SlideItem[] = [];
  for (const path of slideNames) {
    const xml = await zip.file(path)!.async("string");
    const lines: string[] = [];
    for (const p of xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)) {
      const parts: string[] = [];
      for (const t of p[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)) {
        parts.push(unescapeXml(t[1]));
      }
      const line = parts.join("").trim();
      if (line) lines.push(line);
    }
    slides.push({
      title: lines[0] ?? `Slide ${slides.length + 1}`,
      body: lines.slice(1).join("\n"),
    });
  }
  return slides;
}

export async function buildPptxBytes(slides: SlideItem[]): Promise<Uint8Array> {
  const safeSlides = slides.length > 0 ? slides : [{ title: "Untitled Slide", body: "" }];
  const zip = new JSZip();

  const slideOverrides = safeSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )
    .join("");

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides}
</Types>`,
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  );

  const presRels = safeSlides
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
    )
    .join("");
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
  );

  const sldIds = safeSlides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
    .join("");
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIds}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="5143500" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
  );

  safeSlides.forEach((slide, i) => {
    const bodyParas = slide.body
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map(
        (line) =>
          `<a:p><a:r><a:rPr lang="en-US" sz="2000"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`,
      )
      .join("");
    zip.file(
      `ppt/slides/slide${i + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="365760"/><a:ext cx="8229600" cy="914400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3200" b="1"/><a:t>${escapeXml(slide.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1371600"/><a:ext cx="8229600" cy="3200400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${bodyParas}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
    );
  });

  return zip.generateAsync({ type: "uint8array" });
}

// ==========================================
// PDF Creator & Editor (pdf-lib)
// ==========================================

export async function createStarterPdfBytes(title: string, body = "Created inside ZeroDisk Cloud Studio."): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(title, { x: 56, y: 720, size: 22, font: bold, color: rgb(0.1, 0.1, 0.14) });
  body.split("\n").forEach((line, idx) => {
    page.drawText(line, {
      x: 56,
      y: 682 - idx * 18,
      size: 12,
      font: regular,
      color: rgb(0.22, 0.22, 0.28),
    });
  });
  return doc.save();
}

export async function loadPdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

export async function applyPdfOperations(
  bytes: Uint8Array,
  ops: {
    rotatePageIndex?: number | null;
    deletePageIndex?: number | null;
    addBlankPage?: boolean;
    stamp?: { pageIndex: number; text: string; x: number; y: number } | null;
  },
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const doc = await PDFDocument.load(bytes);
  if (ops.addBlankPage) {
    doc.addPage([612, 792]);
  }
  if (
    typeof ops.rotatePageIndex === "number" &&
    ops.rotatePageIndex >= 0 &&
    ops.rotatePageIndex < doc.getPageCount()
  ) {
    const p = doc.getPage(ops.rotatePageIndex);
    p.setRotation(degrees((p.getRotation().angle + 90) % 360));
  }
  if (ops.stamp && ops.stamp.text.trim()) {
    const idx = Math.max(0, Math.min(doc.getPageCount() - 1, ops.stamp.pageIndex));
    const p = doc.getPage(idx);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    p.drawText(ops.stamp.text.trim(), {
      x: Math.max(24, Math.min(540, ops.stamp.x)),
      y: Math.max(24, Math.min(760, ops.stamp.y)),
      size: 13,
      font,
      color: rgb(0.45, 0.2, 0.85),
    });
  }
  if (
    typeof ops.deletePageIndex === "number" &&
    doc.getPageCount() > 1 &&
    ops.deletePageIndex >= 0 &&
    ops.deletePageIndex < doc.getPageCount()
  ) {
    doc.removePage(ops.deletePageIndex);
  }
  const saved = await doc.save();
  return { bytes: saved, pageCount: doc.getPageCount() };
}
