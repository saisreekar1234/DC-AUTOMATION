// ======================================================================
// COVER PAGE TEMPLATE ANALYZER
//
// Reads an uploaded cover-page PDF (any number of pages, any layout) and
// drafts the configuration that coverPageService.renderCoverPage() needs:
//
//   field_mappings   labels + their value boxes   ("Rev." -> revision.revision_code)
//   table_mappings   revision-history tables      (rows, columns, signatures)
//   layout_config    clear_regions that hide sample values already in the PDF
//   report           what was mapped, what stayed as template text, and what
//                    still needs a human decision (unmapped labels / tables)
//
// How it works (no AI, no OCR - plain geometry):
//   1. pdf.js gives every text item with its x/y and every drawn line/rect.
//   2. Lines are turned into table cells; text is assigned to cells.
//   3. A label dictionary (LABELS below) maps label wording to database
//      sources.  The value box is the neighbouring cell (right / below) or the
//      space under the label inside the same cell.
//   4. Header-row keywords find the revision-history table and its columns.
//   5. Optionally a sample document is passed in: any text on the template
//      that equals one of its values (title, doc number...) is mapped too.
//
// To support a new wording, add ONE line to LABELS or COLUMN_LABELS.
// ======================================================================

let pdfjsPromise = null;

const { slugify, slugWords } = require("./mdrRevisionParser");

function loadPdfjs() {
  if (!pdfjsPromise) {
    const spec = process.env.PDFJS_MODULE || "pdfjs-dist/legacy/build/pdf.mjs";
    pdfjsPromise = import(spec);
  }
  return pdfjsPromise;
}

// ----------------------------------------------------------------------
// DICTIONARIES  (edit these to teach the analyzer new wording)
// ----------------------------------------------------------------------

// placement: "auto" (right cell, then cell below, then under the label)
//            "replace" (the label text itself is a placeholder to overwrite)
const LABELS = [
  { re: /^(title|tilte|document title|doc(ument)? description)\s*:?$/i, source: "document.title", placement: "replace", bold: true },
  { re: /^(company|customer|client)\s+doc(ument)?\.?\s*(no|number)\.?\s*:?$/i, source: "document.customer_document_number" },
  { re: /^vendor\s+doc(ument)?\.?\s*(no|number)\.?\s*:?$/i, source: "document.vendor_document_number" },
  { re: /^(document|doc)\.?\s*(no|number)\.?\s*:?$/i, source: "document.document_number" },
  { re: /^doc(ument)?\.?\s*class\.?\s*:?$/i, source: "document.doc_class" },
  { re: /^(doc(ument)?\.?\s*type)\s*:?$/i, source: "document.document_type", segment: 4 },
  { re: /^rev(ision)?\.?\s*:?$/i, source: "revision.revision_code" },
  { re: /^page\.?\s*:?$/i, source: "computed.page_label" },
  { re: /^total\s+number\s+of\s+pages/i, source: "computed.total_pages", valueSide: "right" },
  { re: /^project\s*(name|title)\s*:?$/i, source: "project.project_name" },
  { re: /^(client|customer)\s*(name)?\s*:?$/i, source: "project.client_name" },
  { re: /^project\s*(no|number|code)\.?\s*:?$/i, source: "project.project_code" },
  { re: /^(date|issue date|revision date)\s*:?$/i, source: "revision.revision_date" },
  { re: /^(issued for|issue purpose|purpose of issue|status)\s*:?$/i, source: "revision.issue_purpose" },
  // latest customer transmittal of the document (uploaded transmittal or imported MDR history)
  { re: /^(customer\s+|client\s+|latest\s+)?transmittal\s*(no|number|ref(erence)?)\.?\s*:?$/i, source: "latest_transmittal.transmittal_reference" },
  { re: /^(customer\s+|client\s+)?transmittal\s+date\s*:?$/i, source: "latest_transmittal.transmittal_date" },
  { re: /^customer\s+(rev(ision)?)\.?\s*:?$/i, source: "latest_transmittal.revision" },
  { re: /^(customer|client)\s+(response|comments?|status|code|approval(\s+code)?)\s*:?$/i, source: "latest_transmittal.response_code" },
  { re: /^(sulzer|vendor|submission)\s+transmittal\s*(no|number|ref(erence)?)?\.?\s*:?$/i, source: "latest_transmittal.sulzer_transmittal_number" },
  // the day this cover page is generated
  { re: /^(date\s+of\s+issue|issue\s+date|generated(\s+on)?|generation\s+date|print(ed)?\s+date|date\s+generated)\s*:?$/i, source: "generation.date" },
];

// "Company Document No." in some cover pages is a row of boxes that hold the
// pieces of the document number (MZ-010-SUL-IC-DAT-S00002).
const SEGMENT_LABELS = [
  { re: /^project$/i, index: 0 },
  { re: /^system$/i, index: 1 },
  { re: /^originator$/i, index: 2 },
  { re: /^discipline$/i, index: 3 },
  { re: /^doc\.?\s*type$/i, index: 4 },
  { re: /^sequence$/i, index: 5 },
  { re: /^language$/i, index: 6 },
  { re: /^revision$/i, revision: true },
];

// short headers (PRP'D / CHK'D / APP'D) mean initials + signature image; full words mean the name
const ABBREV = /^(prp'?d|prep'?d|chk'?d|app'?d|apprd)$/i;

// Column headers of the revision-history table
const COLUMN_LABELS = [
  { re: /^rev(\.|ision)?(\s*no\.?)?$/i, key: "revision_code", align: "center" },
  { re: /^((issue|issued|rev(ision)?)\s*)?date(\s*of\s*issue)?$/i, key: "revision_date", align: "center" },
  // short code column (IFR / IFC / IFU ...); a wide column prints the full wording instead (wideAsText)
  { re: /^(issue\s*(purpose|code|type|status)|issued\s*for|purpose(\s*of\s*issue|\s*code)?|ifr\s*\/?\s*ifc.*|ifc\s*\/?\s*ifr.*|ifu|ifr|ifc|status\s*code)$/i, key: "purpose_code", align: "center", wideAsText: true },
  { re: /(desc|reason for issue|purpose|changes)/i, key: "description", align: "left" },
  { re: /^(prp'?d|prep'?d|prepared(\s*by)?:?)$/i, key: "prepared_by", abbreviated: ABBREV },
  { re: /^(chk'?d|checked(\s*by)?:?|reviewed(\s*by)?:?)$/i, key: "reviewed_by", abbreviated: ABBREV },
  { re: /^(app'?d|apprd|approved(\s*by)?:?)$/i, key: "approved_by", abbreviated: ABBREV },
  { re: /^page(\s*no\.?)?$/i, staticText: "-", align: "center" },
  // transmittal columns of a revision table
  { re: /^(sulzer|vendor|submission)\s+transmittal(\s*(no|number|ref(erence)?))?\.?$/i, key: "transmittal_number", align: "center" },
  { re: /^(customer|client|received)\s+transmittal(\s*(no|number|ref(erence)?))?\.?$/i, key: "customer_transmittal_number", align: "center" },
  { re: /^(submission|submitted)\s+date$/i, key: "submitted_date", align: "center" },
  { re: /^(customer|actual)\s+(return(ed)?|response)\s+date$/i, key: "customer_returned_date", align: "center" },
  { re: /^(customer\s+)?(approval|response)\s+code$/i, key: "approval_code", align: "center" },
];

// ----------------------------------------------------------------------
// SMALL HELPERS
// ----------------------------------------------------------------------

const norm = (s) => String(s || "").replace(/[\u2018\u2019\u02BC`]/g, "'").replace(/\s+/g, " ").trim();
const squash = (s) => String(s || "").replace(/\s+/g, "").toLowerCase();
const round1 = (n) => Math.round(n * 10) / 10;

function compose(first, then) {
  // point -> first -> then
  return [
    then[0] * first[0] + then[2] * first[1],
    then[1] * first[0] + then[3] * first[1],
    then[0] * first[2] + then[2] * first[3],
    then[1] * first[2] + then[3] * first[3],
    then[0] * first[4] + then[2] * first[5] + then[4],
    then[1] * first[4] + then[3] * first[5] + then[5],
  ];
}

function applyM(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function cluster(values, tol) {
  const sorted = values.slice().sort((a, b) => a - b);
  const out = [];
  for (const v of sorted) {
    const last = out[out.length - 1];
    if (last && v - last.sum / last.n <= tol) {
      last.sum += v;
      last.n += 1;
    } else {
      out.push({ sum: v, n: 1 });
    }
  }
  return out.map((c) => c.sum / c.n);
}

function coverage(lines, pos, a, b, tol, posKey, aKey, bKey) {
  if (b - a <= 0) return 0;
  const spans = [];
  for (const l of lines) {
    if (Math.abs(l[posKey] - pos) > tol) continue;
    const s = Math.max(a, l[aKey]);
    const e = Math.min(b, l[bKey]);
    if (e > s) spans.push([s, e]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  let covered = 0;
  let curEnd = -Infinity;
  for (const [s, e] of spans) {
    const start = Math.max(s, curEnd);
    if (e > start) covered += e - start;
    curEnd = Math.max(curEnd, e);
  }
  return covered / (b - a);
}

// ----------------------------------------------------------------------
// STEP 1 - read one page: text, lines, filled rectangles
// ----------------------------------------------------------------------

// pdf.js reports colours as "#rrggbb" (newer versions) or as 0-255 numbers (older)
function parseColor(args, gray) {
  const a = args[0];
  if (typeof a === "string" && a[0] === "#" && a.length >= 7) {
    return [parseInt(a.slice(1, 3), 16), parseInt(a.slice(3, 5), 16), parseInt(a.slice(5, 7), 16)];
  }
  if (gray || args.length === 1) return [a, a, a];
  return [args[0], args[1], args[2]];
}

const DRAW = { moveTo: 0, lineTo: 1, curveTo: 2, quadTo: 3, close: 4 };

async function readPage(pdfjs, page) {
  const { OPS } = pdfjs;
  const opList = await page.getOperatorList();
  const textContent = await page.getTextContent();

  const hLines = [];
  const vLines = [];
  const fills = [];

  let ctm = [1, 0, 0, 1, 0, 0];
  let fill = [0, 0, 0];
  const stack = [];
  let pendingOld = null; // old pdf.js format: path is built first, painted later

  const addSubpath = (pts, paint) => {
    if (pts.length < 2) return;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const w = maxX - minX;
    const h = maxY - minY;
    const isRect = pts.length >= 4 && pts.length <= 5 &&
      pts.every((p) => (Math.abs(p[0] - minX) < 0.6 || Math.abs(p[0] - maxX) < 0.6) &&
        (Math.abs(p[1] - minY) < 0.6 || Math.abs(p[1] - maxY) < 0.6));

    if (paint === "fill" && isRect) {
      if (Math.min(w, h) <= 2.6 && Math.max(w, h) > 3) {
        if (w >= h) hLines.push({ y: (minY + maxY) / 2, x1: minX, x2: maxX });
        else vLines.push({ x: (minX + maxX) / 2, y1: minY, y2: maxY });
      } else if (w > 4 && h > 4) {
        fills.push({ x: minX, y: minY, w, h, color: fill.slice() });
      }
      return;
    }

    if (paint === "stroke") {
      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[i + 1];
        if (Math.abs(y1 - y2) < 0.8 && Math.abs(x1 - x2) > 1) hLines.push({ y: (y1 + y2) / 2, x1: Math.min(x1, x2), x2: Math.max(x1, x2) });
        else if (Math.abs(x1 - x2) < 0.8 && Math.abs(y1 - y2) > 1) vLines.push({ x: (x1 + x2) / 2, y1: Math.min(y1, y2), y2: Math.max(y1, y2) });
      }
    }
  };

  const paintPath = (subpaths, paint) => {
    for (const sp of subpaths) addSubpath(sp, paint);
  };

  // new pdf.js: flat array  [0,x,y, 1,x,y, 1,x,y, 4, ...]
  const parseNewPath = (data) => {
    const subs = [];
    let cur = null;
    let i = 0;
    while (i < data.length) {
      const op = data[i++];
      if (op === DRAW.moveTo) { cur = [applyM(ctm, data[i], data[i + 1])]; subs.push(cur); i += 2; }
      else if (op === DRAW.lineTo) { if (cur) cur.push(applyM(ctm, data[i], data[i + 1])); i += 2; }
      else if (op === DRAW.curveTo) { i += 6; }
      else if (op === DRAW.quadTo) { i += 4; }
      else if (op === DRAW.close) { if (cur && cur.length) cur.push(cur[0]); }
      else break;
    }
    return subs;
  };

  // old pdf.js: ops array + coords array
  const parseOldPath = (ops, coords) => {
    const subs = [];
    let cur = null;
    let c = 0;
    for (const op of ops) {
      if (op === OPS.moveTo) { cur = [applyM(ctm, coords[c], coords[c + 1])]; subs.push(cur); c += 2; }
      else if (op === OPS.lineTo) { if (cur) cur.push(applyM(ctm, coords[c], coords[c + 1])); c += 2; }
      else if (op === OPS.curveTo) c += 6;
      else if (op === OPS.curveTo2 || op === OPS.curveTo3) c += 4;
      else if (op === OPS.rectangle) {
        const [x, y, w, h] = [coords[c], coords[c + 1], coords[c + 2], coords[c + 3]];
        c += 4;
        const r = [applyM(ctm, x, y), applyM(ctm, x + w, y), applyM(ctm, x + w, y + h), applyM(ctm, x, y + h)];
        r.push(r[0]);
        subs.push(r);
      } else if (op === OPS.closePath) { if (cur && cur.length) cur.push(cur[0]); }
    }
    return subs;
  };

  const paintKind = (op) => {
    if (op === OPS.stroke || op === OPS.closeStroke) return "stroke";
    if (op === OPS.fill || op === OPS.eoFill) return "fill";
    if (op === OPS.fillStroke || op === OPS.eoFillStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke) return "both";
    return null;
  };

  const paintBoth = (subs) => { paintPath(subs, "fill"); paintPath(subs, "stroke"); };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    if (fn === OPS.save) stack.push({ ctm: ctm.slice(), fill: fill.slice() });
    else if (fn === OPS.restore) { const s = stack.pop(); if (s) { ctm = s.ctm; fill = s.fill; } }
    else if (fn === OPS.transform) ctm = compose(args, ctm);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm: ctm.slice(), fill: fill.slice() });
      if (Array.isArray(args) && args[0]) ctm = compose(args[0], ctm);
    } else if (fn === OPS.paintFormXObjectEnd) { const s = stack.pop(); if (s) { ctm = s.ctm; fill = s.fill; } }
    else if (fn === OPS.setFillRGBColor) fill = parseColor(args);
    else if (fn === OPS.setFillGray) fill = parseColor([args[0]], true);
    else if (fn === OPS.constructPath) {
      if (Array.isArray(args[0])) {
        // old format: remember the path until a paint operator arrives
        pendingOld = parseOldPath(args[0], args[1]);
      } else {
        const kind = paintKind(args[0]);
        if (!kind) continue; // clip / endPath
        const raw = args[1] && args[1][0] ? args[1][0] : [];
        const data = Array.from(raw);
        const subs = parseNewPath(data);
        if (kind === "both") paintBoth(subs); else paintPath(subs, kind);
      }
    } else if (pendingOld) {
      const kind = paintKind(fn);
      if (kind) {
        if (kind === "both") paintBoth(pendingOld); else paintPath(pendingOld, kind);
        pendingOld = null;
      } else if (fn === OPS.endPath || fn === OPS.clip || fn === OPS.eoClip) {
        if (fn === OPS.endPath) pendingOld = null;
      }
    }
  }

  const fontBold = {};
  const isBold = (fontName) => {
    if (fontName in fontBold) return fontBold[fontName];
    let bold = false;
    try {
      const f = page.commonObjs.get(fontName);
      bold = !!(f && (f.bold || /bold/i.test(f.name || "")));
    } catch (e) { /* font not loaded: treat as regular */ }
    fontBold[fontName] = bold;
    return bold;
  };

  const items = [];
  for (const it of textContent.items) {
    const str = it.str;
    if (!str || !str.trim()) continue;
    const size = Math.hypot(it.transform[0], it.transform[1]) || it.height || 9;
    items.push({
      str,
      x: it.transform[4],
      y: it.transform[5],
      w: it.width,
      size,
      bold: isBold(it.fontName),
    });
  }

  const [x0, y0, x1, y1] = page.view;
  return { width: x1 - x0, height: y1 - y0, hLines, vLines, fills, items };
}

// ----------------------------------------------------------------------
// STEP 2 - lines -> cells, text -> cells
// ----------------------------------------------------------------------

function buildCells(pg) {
  // Rasterise every table line, then flood-fill: each closed region that is
  // fully enclosed by lines is a cell.  Merged cells and cells crossed by
  // unrelated lines elsewhere on the page come out right automatically.
  if (!pg.hLines.length && !pg.vLines.length) return [];
  const S = 2; // pixels per point
  const W = Math.ceil(pg.width * S) + 2;
  const H = Math.ceil(pg.height * S) + 2;
  const wall = new Uint8Array(W * H);
  const toRow = (y) => Math.round((pg.height - y) * S);
  const toCol = (x) => Math.round(x * S);

  const mark = (c0, r0, c1, r1) => {
    for (let r = Math.max(0, r0); r <= Math.min(H - 1, r1); r++) {
      const base = r * W;
      for (let c = Math.max(0, c0); c <= Math.min(W - 1, c1); c++) wall[base + c] = 1;
    }
  };
  for (const l of pg.hLines) { const r = toRow(l.y); mark(toCol(l.x1) - 1, r - 1, toCol(l.x2) + 1, r + 1); }
  for (const l of pg.vLines) { const c = toCol(l.x); mark(c - 1, toRow(l.y2) - 1, c + 1, toRow(l.y1) + 1); }

  const label = new Int32Array(W * H); // 0 = unvisited, -1 = outside
  const stack = [];
  const flood = (start, id, track) => {
    let minC = W, maxC = 0, minR = H, maxR = 0, count = 0;
    stack.length = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const p = stack.pop();
      const r = (p / W) | 0;
      const c = p - r * W;
      if (track) {
        count++;
        if (c < minC) minC = c; if (c > maxC) maxC = c;
        if (r < minR) minR = r; if (r > maxR) maxR = r;
      }
      if (c > 0 && !wall[p - 1] && !label[p - 1]) { label[p - 1] = id; stack.push(p - 1); }
      if (c < W - 1 && !wall[p + 1] && !label[p + 1]) { label[p + 1] = id; stack.push(p + 1); }
      if (r > 0 && !wall[p - W] && !label[p - W]) { label[p - W] = id; stack.push(p - W); }
      if (r < H - 1 && !wall[p + W] && !label[p + W]) { label[p + W] = id; stack.push(p + W); }
    }
    return { minC, maxC, minR, maxR, count };
  };

  // the page background (everything that touches the page edge)
  for (let c = 0; c < W; c++) {
    if (!wall[c] && !label[c]) flood(c, -1, false);
    const b = (H - 1) * W + c;
    if (!wall[b] && !label[b]) flood(b, -1, false);
  }
  for (let r = 0; r < H; r++) {
    const l = r * W;
    if (!wall[l] && !label[l]) flood(l, -1, false);
    const rt = r * W + W - 1;
    if (!wall[rt] && !label[rt]) flood(rt, -1, false);
  }

  const cells = [];
  let id = 1;
  for (let p = 0; p < W * H; p++) {
    if (wall[p] || label[p]) continue;
    const box = flood(p, id++, true);
    const wPx = box.maxC - box.minC + 1;
    const hPx = box.maxR - box.minR + 1;
    if (box.count < 60 || wPx < 8 || hPx < 8) continue;
    if (box.count / (wPx * hPx) < 0.6) continue; // a frame around other cells, not a cell
    const grow = 1; // walls were drawn ~1pt thick; grow back to the line centres
    const x = box.minC / S - grow;
    const x2 = (box.maxC + 1) / S + grow;
    const yTop = pg.height - box.minR / S + grow;
    const yBot = pg.height - (box.maxR + 1) / S - grow;
    if ((x2 - x) > pg.width * 0.97 && (yTop - yBot) > pg.height * 0.9) continue;
    cells.push({ x, y: yBot, w: x2 - x, h: yTop - yBot, items: [], text: "", shaded: false });
  }

  // shading (grey header cells)
  for (const c of cells) {
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    let top = null;
    for (const f of pg.fills) {
      if (cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h) top = f; // later fills paint over earlier ones
    }
    if (top) {
      const [r, g, b] = top.color;
      if (Math.abs(r - g) < 12 && Math.abs(g - b) < 12 && r > 140 && r < 245) c.shaded = true;
    }
  }
  return cells;
}

// pdf.js joins text runs that are close together, so two neighbouring header cells ("ISSUE PURPOSE" |
// "DESCRIPTION") can arrive as ONE item.  Cut such an item at the cell border (at a space).
function splitAcrossCells(item, cells) {
  const cy = item.y + item.size * 0.35;
  const x1 = item.x;
  const x2 = item.x + item.w;
  const row = cells.filter((c) => cy >= c.y && cy <= c.y + c.h && x1 < c.x + c.w - 1.5 && x2 > c.x + 1.5);
  if (row.length < 2 || !/\s/.test(item.str.trim())) return [item];

  const perChar = item.w / Math.max(item.str.length, 1);
  const parts = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(item.str))) {
    const px = x1 + m.index * perChar;
    const pw = m[0].length * perChar;
    const host = row.find((c) => px + pw / 2 >= c.x && px + pw / 2 <= c.x + c.w);
    const last = parts[parts.length - 1];
    if (last && last.host === host) { last.str += item.str.slice(last.end, m.index) + m[0]; last.end = m.index + m[0].length; last.w = (m.index + m[0].length) * perChar - last.startChar * perChar; }
    else parts.push({ host, str: m[0], startChar: m.index, end: m.index + m[0].length, x: px, w: pw });
  }
  if (parts.length < 2) return [item];
  return parts.map((q) => Object.assign({}, item, { str: q.str, x: q.x, w: q.w }));
}

function assignText(cells, rawItems) {
  const items = rawItems.flatMap((it) => splitAcrossCells(it, cells));
  const free = [];
  for (const it of items) {
    const cx = it.x + it.w / 2;
    const cy = it.y + it.size * 0.35;
    let best = null;
    for (const c of cells) {
      if (cx >= c.x && cx <= c.x + c.w && cy >= c.y && cy <= c.y + c.h) {
        if (!best || c.w * c.h < best.w * best.h) best = c;
      }
    }
    if (best) best.items.push(it);
    else free.push(it);
  }

  for (const c of cells) {
    const sorted = c.items.slice().sort((a, b) => (Math.abs(a.y - b.y) > 2 ? b.y - a.y : a.x - b.x));
    c.text = norm(sorted.map((i) => i.str).join(" "));
    c.size = sorted.length ? Math.max(...sorted.map((i) => i.size)) : 0;
    c.bold = sorted.length ? sorted.some((i) => i.bold) : false;
    if (sorted.length) {
      c.tx1 = Math.min(...sorted.map((i) => i.x));
      c.tx2 = Math.max(...sorted.map((i) => i.x + i.w));
      c.ty = sorted[0].y; // first line baseline
    }
  }
  return free;
}

function buildLines(free) {
  const sorted = free.slice().sort((a, b) => (Math.abs(a.y - b.y) > 2 ? b.y - a.y : a.x - b.x));
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= 2 && it.x - last.x2 < it.size * 1.6) {
      last.text += (it.x - last.x2 > it.size * 0.25 ? " " : "") + it.str;
      last.x2 = it.x + it.w;
      last.size = Math.max(last.size, it.size);
      last.bold = last.bold || it.bold;
    } else {
      lines.push({ text: it.str, x: it.x, x2: it.x + it.w, y: it.y, size: it.size, bold: it.bold });
    }
  }
  for (const l of lines) { l.text = norm(l.text); l.w = l.x2 - l.x; }
  return lines.filter((l) => l.text);
}

// ----------------------------------------------------------------------
// STEP 3 - helpers for field construction
// ----------------------------------------------------------------------

function matchLabel(text) {
  const t = norm(text);
  if (!t || t.length > 60) return null;
  return LABELS.find((l) => l.re.test(t)) || null;
}

// "COMPANY DOC. NO.: SDOC-1234"  ->  the label part and what follows
function prefixLabel(text) {
  const t = norm(text);
  for (const l of LABELS) {
    if (l.placement === "replace") continue;
    const src = l.re.source.replace(/\\s\*:\?\$$/, "\\s*:?").replace(/\$$/, "");
    const m = new RegExp("^(" + src + ")\\s+(\\S.*)$", l.re.flags).exec(t);
    if (m && m[m.length - 1]) return { label: l, rest: m[m.length - 1] };
  }
  return null;
}

// hide a sample value that is printed inside a value box (its text can overflow the box edge)
function clearCellText(out, pageNo, cell) {
  if (!cell || !cell.items || !cell.items.length) return;
  const x1 = Math.min(...cell.items.map((i) => i.x)), x2 = Math.max(...cell.items.map((i) => i.x + i.w));
  const y1 = Math.min(...cell.items.map((i) => i.y)), y2 = Math.max(...cell.items.map((i) => i.y + i.size));
  out.clear.push({ pages: [pageNo], x: round1(Math.max(cell.x + 2, x1 - 1)), y: round1(Math.max(cell.y + 2, y1 - 2)), width: round1(Math.min(cell.w - 4, x2 - x1 + 2)), height: round1(Math.min(cell.h - 4, y2 - y1 + 3)) });
}

function isLabelText(text) {
  return !!matchLabel(text) || SEGMENT_LABELS.some((s) => s.re.test(norm(text)));
}

function cellInner(cell, inset = 3) {
  return { x: round1(cell.x + inset), y: round1(cell.y + inset), width: round1(cell.w - inset * 2), height: round1(cell.h - inset * 2) };
}

function fitMaxLines(height, size) {
  return Math.max(1, Math.floor(height / (size * 1.15)));
}

function valueFont(cell, fallback = 9) {
  const s = cell && cell.size ? cell.size : fallback;
  return Math.min(Math.max(round1(s), 6), 14);
}

function neighbour(cells, cell, side) {
  const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  let best = null;
  for (const c of cells) {
    if (c === cell) continue;
    if (side === "right") {
      if (Math.abs(c.x - (cell.x + cell.w)) > 3) continue;
      if (overlap(c.y, c.y + c.h, cell.y, cell.y + cell.h) < Math.min(c.h, cell.h) * 0.6) continue;
      if (!best || c.x < best.x) best = c;
    } else if (side === "below") {
      if (Math.abs(c.y + c.h - cell.y) > 3) continue;
      if (overlap(c.x, c.x + c.w, cell.x, cell.x + cell.w) < Math.min(c.w, cell.w) * 0.6) continue;
      if (!best || c.y > best.y) best = c;
    }
  }
  return best;
}

// ----------------------------------------------------------------------
// STEP 4 - revision-history table
// ----------------------------------------------------------------------

function bandsOf(cells) {
  const bands = [];
  for (const c of cells) {
    let b = bands.find((x) => Math.abs(x.y - c.y) < 1.8 && Math.abs(x.h - c.h) < 1.8);
    if (!b) { b = { y: c.y, h: c.h, cells: [] }; bands.push(b); }
    b.cells.push(c);
  }
  for (const b of bands) {
    b.cells.sort((p, q) => p.x - q.x);
    b.sig = b.cells.map((c) => Math.round(c.x / 2)).join(",") + "|" + Math.round((b.cells[b.cells.length - 1].x + b.cells[b.cells.length - 1].w) / 2);
  }
  return bands.filter((b) => b.cells.length >= 2).sort((p, q) => q.y - p.y); // top -> bottom
}

function columnInfo(text) {
  const t = norm(text);
  if (!t) return null;
  return COLUMN_LABELS.find((c) => c.re.test(t)) || null;
}

function headerScore(band) {
  let hits = 0;
  for (const c of band.cells) if (columnInfo(c.text)) hits++;
  return hits;
}

function sampleDateFormat(texts) {
  for (const t of texts) {
    if (/^\d{1,2}-[A-Za-z]{3}-\d{4}$/.test(t)) return texts.some((x) => /^\d-[A-Za-z]{3}-/.test(x)) ? "D-MMM-YYYY" : "DD-MMM-YYYY";
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t)) return "DD/MM/YYYY";
    if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(t)) return "DD-MM-YYYY";
  }
  return null;
}

function detectTables(pageNo, cells, pg) {
  const bands = bandsOf(cells);
  const tables = [];
  const unmapped = [];
  const used = new Set();

  let i = 0;
  while (i < bands.length) {
    // a run of vertically touching bands that share the same column layout
    let j = i;
    while (j + 1 < bands.length &&
      bands[j + 1].sig === bands[i].sig &&
      Math.abs(bands[j].y - (bands[j + 1].y + bands[j + 1].h)) < 3) j++;
    const run = bands.slice(i, j + 1);
    i = j + 1;
    if (run.length < 2) continue;

    const nCols = run[0].cells.length;
    if (nCols < 2) continue;

    // header band: at one end of the run, with column keywords
    const first = run[0], last = run[run.length - 1];
    const scoreFirst = headerScore(first), scoreLast = headerScore(last);
    let headerBand = null, headerAt = null;
    if (scoreLast >= 2 && scoreLast >= scoreFirst) { headerBand = last; headerAt = "bottom"; }
    else if (scoreFirst >= 2) { headerBand = first; headerAt = "top"; }

    let dataBands = run;
    let headerCells = null;
    let nearTexts = null;

    if (headerBand) {
      dataBands = headerAt === "bottom" ? run.slice(0, -1) : run.slice(1);
      headerCells = headerBand.cells.map((c) => columnInfo(c.text));
    } else {
      // header may be a different set of cells touching the block (cells that span
      // several rows, or a second header row) - look at what touches the block
      const blockTop = run[0].y + run[0].h;
      const blockBottom = run[run.length - 1].y;
      const near = cells.filter((c) => !run.some((b) => b.cells.includes(c)) && c.text &&
        ((Math.abs(c.y - blockTop) <= 3) || (Math.abs(c.y + c.h - blockBottom) <= 3)));
      const info = run[0].cells.map((col) => {
        const cx = col.x + col.w / 2;
        const cands = near.filter((c) => cx >= c.x && cx <= c.x + c.w && columnInfo(c.text));
        if (!cands.length) return null;
        // nearest to the block edge
        cands.sort((a, b) => Math.min(Math.abs(a.y - blockTop), Math.abs(a.y + a.h - blockBottom)) - Math.min(Math.abs(b.y - blockTop), Math.abs(b.y + b.h - blockBottom)));
        return { info: columnInfo(cands[0].text), text: cands[0].text, cell: cands[0], below: cands[0].y + cands[0].h <= blockBottom + 3 };
      });
      const hits = info.filter(Boolean).length;
      if (hits >= 2) {
        info.forEach((x) => { if (x) used.add(x.cell); });
        nearTexts = info.map((x) => (x ? x.text : ""));
        headerCells = info.map((x) => (x ? x.info : null));
        headerAt = info.find(Boolean).below ? "bottom" : "top";
      }
    }

    const isRevisionTable = headerCells &&
      headerCells.some((c) => c && c.key === "revision_code") &&
      headerCells.some((c) => c && (c.key === "revision_date" || c.key === "description"));

    if (isRevisionTable && dataBands.length < 3) continue;

    const slotsOrdered = (headerAt === "top" ? dataBands.slice().sort((a, b) => b.y - a.y) : dataBands.slice().sort((a, b) => a.y - b.y));

    if (!isRevisionTable) {
      // small header blocks (logo / title / Rev. / Page) are not data tables
      const looksLikeLabels = run.some((b) => b.cells.some((c) => c.text && isLabelText(c.text)));
      if (dataBands.length < 3 || looksLikeLabels) continue;
      // table we cannot fill from the database (e.g. a document list)
      for (const b of run) b.cells.forEach((c) => used.add(c));
      const headerTexts = (headerBand ? headerBand.cells : run[0].cells).map((c) => c.text);
      unmapped.push({
        page: pageNo,
        kind: "table",
        guess: headerTexts.some((t) => /document number|title|status/i.test(t)) ? "document_list" : "unknown_table",
        header: headerTexts,
        rows: dataBands.length,
        x: round1(run[0].cells[0].x),
        y: round1(Math.min(...run.map((b) => b.y))),
        reason: "No database source for this table. Tell me which data it should show.",
      });
      continue;
    }

    // ---- build the table mapping ----
    const dateTexts = [];
    let sizeSeen = 0;
    for (const b of dataBands) for (const c of b.cells) {
      if (c.text) { sizeSeen = Math.max(sizeSeen, c.size); }
    }
    const dateColIdx = headerCells.findIndex((c) => c && c.key === "revision_date");
    if (dateColIdx >= 0) for (const b of dataBands) if (b.cells[dateColIdx] && b.cells[dateColIdx].text) dateTexts.push(b.cells[dateColIdx].text);

    const columns = dataBands[0].cells.map((cell, idx) => {
      const info = headerCells[idx];
      const headerText = headerBand ? headerBand.cells[idx].text : (nearTexts ? nearTexts[idx] : "");
      const col = { width: round1(cell.w) };
      if (!info) return col;
      if (info.key) col.key = info.key;
      if (info.wideAsText && cell.w >= 140) col.key = "description";
      if (info.staticText) col.staticText = info.staticText;
      col.align = info.align || "left";
      if (info.abbreviated && info.abbreviated.test(norm(headerText || "x"))) {
        col.format = "initials";
        col.signature = true;
      } else if (info.key && /_by$/.test(info.key)) {
        col.signature = false;
        col.align = "center";
      }
      if (info.key === "description") col.emptyText = "-";
      return col;
    });
    // the description "-" mimics the sample sheets that show a dash when empty; drop it
    // for tables that are not the "REV. NO. / PAGE NO." revision-control style
    if (!headerCells.some((c) => c && c.staticText)) columns.forEach((c) => delete c.emptyText);

    const bodySize = sizeSeen ? Math.min(Math.max(round1(sizeSeen), 6), 11) : Math.min(9, Math.max(6, round1(dataBands[0].h * 0.45)));
    const table = {
      type: "revision_history",
      pages: [pageNo],
      x: round1(dataBands[0].cells[0].x),
      bodyFontSize: bodySize,
      dateFormat: sampleDateFormat(dateTexts) || "DD-MM-YYYY",
      rowSlots: slotsOrdered.map((b) => ({ y: round1(b.y), height: round1(b.h) })),
      columns,
    };
    tables.push(table);

    // sample rows already printed in the template must be hidden
    const clear = [];
    for (const b of dataBands) for (const c of b.cells) if (c.text) clear.push({ pages: [pageNo], x: round1(c.x + 2.5), y: round1(c.y + 2.5), width: round1(c.w - 5), height: round1(c.h - 5) });
    tables[tables.length - 1]._clear = clear;
    for (const b of run) b.cells.forEach((c) => used.add(c));
  }
  return { tables, unmapped, used };
}

// ----------------------------------------------------------------------
// STEP 5 - labelled fields
// ----------------------------------------------------------------------

// every place a template mentions a revision ("Rev. A", "REV B", "Revision: C") must show the document's
// CURRENT revision.  Returns the text with the letter replaced by {revision.revision_code}, or null.
//   * with a sample document only the sample's own revision letter is replaced (safest)
//   * without one a single capital letter or a number is taken as the revision
const REV_MENTION = /\b(rev(?:ision)?)(\.\s*|\s+|\s*[:\-]\s*)([A-Za-z]{1,2}|\d{1,2})(?![A-Za-z0-9])/gi;
const NOT_A_REVISION_WORD = new Set(["NO", "ID", "AT", "OF", "BY", "ON", "TO", "IS", "IN", "AS", "OR", "IT", "BE", "DO", "NA", "NR"]);

function echoRevision(text, sampleRev) {
  let changed = false;
  const out = String(text).replace(REV_MENTION, (match, word, sep, token) => {
    const t = token.toUpperCase();
    if (NOT_A_REVISION_WORD.has(t)) return match;
    if (sampleRev) { if (t !== String(sampleRev).toUpperCase()) return match; }
    else if (!(/^[A-Z]$/.test(token) || /^\d{1,2}$/.test(token))) return match;
    changed = true;
    return word + sep + "{revision.revision_code}";
  });
  return changed ? out : null;
}

function analyzePage(pageNo, pg, totalPages, sample) {
  const sampleRev = sample && sample.revision ? String(sample.revision) : null;
  const cells = buildCells(pg);
  const free = assignText(cells, pg.items);
  const lines = buildLines(free);

  const out = {
    fields: [],
    clear: [],
    mapped: [],
    kept: [],
    unmapped: [],
    qrcodes: [],
    custom: [],
  };

  const { tables, unmapped: unmappedTables, used } = detectTables(pageNo, cells, pg);
  out.unmapped.push(...unmappedTables);
  for (const t of tables) { out.clear.push(...(t._clear || [])); delete t._clear; }
  out.tables = tables;

  const addField = (f, label, how) => {
    out.fields.push(Object.assign({ pages: [pageNo] }, f));
    out.mapped.push({ page: pageNo, label, source: f.source || f.template, how });
  };

  const tableCells = used;
  const pageMid = pg.width / 2;

  // bounds of the widest table on the page: used to size free-text placeholders
  const tableBounds = cells.length
    ? { x: Math.min(...cells.map((c) => c.x)), x2: Math.max(...cells.map((c) => c.x + c.w)) }
    : { x: 50, x2: pg.width - 50 };

  // ---------- segment group (project / system / originator ... row of boxes) ----------
  const handledCells = new Set();
  for (const band of bandsOf(cells)) {
    const hits = band.cells.map((c) => SEGMENT_LABELS.find((s) => s.re.test(norm(c.text))));
    if (hits.filter(Boolean).length >= 4) {
      band.cells.forEach((c, idx) => { if (!hits[idx]) handledCells.add(c); });
      // the row title sits to the left of the band and spans its height
      const leftTitle = cells.filter((c) => c.x + c.w <= band.cells[0].x + 3 && Math.abs(c.x + c.w - band.cells[0].x) < 3 && c.y <= band.y + band.h && c.y + c.h >= band.y);
      leftTitle.forEach((c) => handledCells.add(c));
      const below = band.cells.map((c) => neighbour(cells, c, "below"));
      band.cells.forEach((c, idx) => {
        const seg = hits[idx];
        const target = below[idx];
        if (!seg || !target) return;
        handledCells.add(c);
        handledCells.add(target);
        clearCellText(out, pageNo, target);
        const size = valueFont(target, 10);
        const f = Object.assign({}, cellInner(target), {
          fontSize: size, minFontSize: 5, align: "center", wrap: true,
          maxLines: fitMaxLines(target.h - 4, size),
        });
        if (seg.revision) f.source = "revision.revision_code";
        else { f.source = "document.document_number"; f.split = { delimiter: "-", index: seg.index }; f.emptyText = "-"; }
        addField(f, c.text, "box under label");
      });
    }
  }

  // a row of 3+ cells where several hold label words is the header of a table
  // (Document Number | Title | Status), not a set of fields
  for (const band of bandsOf(cells)) {
    if (band.cells.length >= 3 && band.cells.filter((c) => c.text && matchLabel(c.text)).length >= 2) {
      band.cells.forEach((c) => handledCells.add(c));
    }
  }

  // ---------- label cells ----------
  for (const cell of cells) {
    if (handledCells.has(cell) || tableCells.has(cell) || !cell.text) continue;
    let label = matchLabel(cell.text);
    let inlineValue = false;

    // "COMPANY DOC. NO.:" with an old sample value printed under/after it
    if (!label) {
      const pref = prefixLabel(cell.text);
      if (pref && pref.label.source !== "document.document_number") {
        label = pref.label;
        inlineValue = true;
      } else if (pref) {
        out.kept.push({ page: pageNo, text: cell.text, reason: "label and value are one printed text; left as in the template" });
        continue;
      } else continue;
    }

    // sample value lines under the first (label) line must be hidden
    if (inlineValue && cell.items.length > 1) {
      const firstY = cell.ty;
      const old = cell.items.filter((it) => it.y < firstY - 2);
      if (old.length) {
        const x1 = Math.min(...old.map((i) => i.x)), x2 = Math.max(...old.map((i) => i.x + i.w));
        const y1 = Math.min(...old.map((i) => i.y)), sz = Math.max(...old.map((i) => i.size));
        out.clear.push({ pages: [pageNo], x: round1(x1 - 1), y: round1(y1 - sz * 0.3), width: round1(x2 - x1 + 2), height: round1(sz * 1.4) });
      }
    }

    // placeholder cell: the label text itself is replaced by the value (TITLE:)
    if (label.placement === "replace") {
      const textBox = { x: cell.tx1 - 1, y: cell.ty - cell.size * 0.25, width: cell.tx2 - cell.tx1 + 2, height: cell.size * 1.3 };
      out.clear.push({ pages: [pageNo], x: round1(textBox.x), y: round1(textBox.y), width: round1(textBox.width), height: round1(textBox.height) });
      const size = Math.min(Math.max(cell.size, 8), 11);
      const f = {
        x: round1(cell.x + 6), y: round1(cell.y + 2), width: round1(cell.w - 12), height: round1(cell.h - 4),
        fontSize: size, minFontSize: 6, align: "center", wrap: true, maxLines: fitMaxLines(cell.h - 4, size),
        fontWeight: label.bold || cell.bold ? "bold" : undefined, source: label.source, whiteout: false,
      };
      addField(f, cell.text, "placeholder replaced");
      continue;
    }

    const right = neighbour(cells, cell, "right");
    const rightIsLabel = right && right.text && isLabelText(right.text);
    const below = neighbour(cells, cell, "below");
    const belowIsLabel = below && below.text && isLabelText(below.text);

    let target = null;
    let how = "";
    if (cell.shaded) {
      // grey header cell: its value is the box underneath (or to the right if that is white)
      if (below && !belowIsLabel && !below.shaded) { target = below; how = "box under label"; }
      else if (right && !rightIsLabel && !right.shaded) { target = right; how = "box to the right"; }
    } else {
      if (right && !rightIsLabel && !right.shaded) { target = right; how = "box to the right"; }
      else if (below && !belowIsLabel && !below.shaded && below.x === cell.x && below.w === cell.w && !cell.text.endsWith(":")) {
        target = below; how = "box under label";
      }
    }

    if (target && !handledCells.has(target)) {
      handledCells.add(target);
      clearCellText(out, pageNo, target);
      const size = valueFont(target.text ? target : cell, 9);
      const f = Object.assign({}, cellInner(target), {
        source: label.source, fontSize: size, minFontSize: 5, align: "center", wrap: true,
        maxLines: fitMaxLines(target.h - 4, size),
      });
      // a sample value that wrapped onto two lines in the template may wrap again
      const printedLines = new Set(target.items.map((i) => Math.round(i.y))).size;
      if (printedLines > f.maxLines) f.maxLines = printedLines;
      addField(f, cell.text, how);
      continue;
    }

    // value goes below the label, inside the same cell (COMPANY DOC. NO.:)
    if (cell.h >= cell.size * 2.6 && cell.ty) {
      const size = Math.min(Math.max(cell.size, 8), 11);
      const y = cell.ty - size * 1.55;
      if (y > cell.y + 1) {
        const f = {
          x: round1(cell.x + 6), y: round1(y - size * 0.25), width: round1(cell.w - 12), height: round1(size * 1.4),
          source: label.source, fontSize: size, minFontSize: 6, align: "center", wrap: true, maxLines: 1,
          fontWeight: "bold",
        };
        addField(f, cell.text, "below label in same cell");
        continue;
      }
    }

    out.unmapped.push({ page: pageNo, kind: "field", label: cell.text, suggested_source: label.source, reason: "no empty box found next to this label" });
  }

  // grey label cells that are not in the dictionary (Contract No., SDR Code ...):
  // they become CUSTOM fields  custom.<label>  - filled from the document's MDR column of that
  // name or from a project constant; the value printed in the template stays as the default.
  for (const cell of cells) {
    if (!cell.shaded || !cell.text || handledCells.has(cell) || tableCells.has(cell)) continue;
    if (matchLabel(cell.text) || SEGMENT_LABELS.some((s) => s.re.test(norm(cell.text)))) continue;
    // value box: directly under a grey header cell, or (IP Security | COMPANY USE) to its right
    let below = neighbour(cells, cell, "below");
    if (!below || below.shaded || below.x !== cell.x) {
      const right = neighbour(cells, cell, "right");
      below = right && !right.shaded && !(right.text && isLabelText(right.text)) && right.h <= cell.h * 1.6 ? right : null;
    }
    if (!below || handledCells.has(below)) continue;
    const key = slugify(cell.text);
    if (!key || key.length < 2) continue;

    handledCells.add(below);
    clearCellText(out, pageNo, below);
    const size = valueFont(below, 9);
    const printed = below.text || "";
    const f = Object.assign({}, cellInner(below), {
      source: "custom." + key, fontSize: size, minFontSize: 5, align: "center", wrap: true,
      maxLines: Math.max(fitMaxLines(below.h - 4, size), new Set(below.items.map((i) => Math.round(i.y))).size),
    });
    if (printed) f.default = printed;
    out.fields.push(Object.assign({ pages: [pageNo] }, f));
    out.custom.push({ page: pageNo, label: cell.text, key, printed_value: printed || null, source: "custom." + key });
  }

  // ---------- free text lines ----------
  const seen = new Set();
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const t = line.text;
    const lineCenter = line.x + line.w / 2;
    const centred = Math.abs(lineCenter - pageMid) < pg.width * 0.09;
    const boxFor = (padX = 40) => ({
      x: round1(line.x - padX), y: round1(line.y - line.size * 0.3), width: round1(line.w + padX * 2), height: round1(line.size * 1.35),
    });

    // {QRCODE}
    if (/^\{\s*qr\s*code\s*\}$/i.test(t)) {
      // find the cell that holds it (already handled as cell text) - draw into that cell
      continue;
    }

    // "Page 2 of 12"
    const pm = /^page\s+\d+\s+of\s+\d+$/i.exec(t);
    if (pm) {
      const b = boxFor(10);
      out.clear.push({ pages: [pageNo], x: b.x + 8, y: b.y, width: b.width - 16, height: b.height });
      addField({ x: b.x, y: b.y, width: b.width, height: b.height, template: "Page {computed.page_number} of {computed.total_pages}", fontSize: round1(line.size), align: "right", whiteout: false }, t, "page counter text");
      continue;
    }

    // exact placeholder word on its own (big "TILTE:" on the first page)
    const lm = matchLabel(t);
    if (lm && lm.placement === "replace") {
      const size = Math.min(Math.max(line.size, 9), 20);
      const width = Math.max(200, tableBounds.x2 - tableBounds.x - 20);
      const x = tableBounds.x + 10;
      const h = size * 2.6;
      const cy = line.y + line.size * 0.3;
      out.clear.push({ pages: [pageNo], x: round1(line.x - 2), y: round1(line.y - line.size * 0.25), width: round1(line.w + 4), height: round1(line.size * 1.3) });
      addField({
        x: round1(x), y: round1(cy - h / 2), width: round1(width), height: round1(h),
        source: lm.source, fontSize: size, minFontSize: 8, align: "center", wrap: true, maxLines: 3,
        fontWeight: line.bold ? "bold" : undefined, whiteout: false,
      }, t, "placeholder replaced");
      continue;
    }

    // placeholder word inside a longer text ("Appendix 1 - TITLE ......... 4")
    if (/\b(TITLE|TILTE)\b/.test(t) && !lm && t.length > 8) {
      const tpl = t.replace(/\b(TITLE|TILTE)\b/, "{document.title}");
      const b = boxFor(0);
      out.clear.push({ pages: [pageNo], x: b.x - 1, y: b.y, width: b.width + 2, height: b.height });
      addField({
        x: round1(line.x), y: b.y, width: round1(Math.max(line.w * 1.6, 300)), height: b.height,
        template: tpl, fontSize: round1(line.size), minFontSize: 6, align: "left",
        fontWeight: line.bold ? "bold" : undefined, whiteout: false,
      }, t, "title placeholder in text");
      continue;
    }

    // a revision mentioned anywhere in the line:  "Rev. E", "Document No: X-1  Rev A", "Revision: B"
    const echoed = (t.length <= 90 || sampleRev) ? echoRevision(t, sampleRev) : null;
    if (echoed) {
      const b = boxFor(30);
      out.clear.push({ pages: [pageNo], x: round1(line.x - 1), y: b.y, width: round1(line.w + 2), height: b.height });
      addField({
        x: b.x, y: b.y, width: b.width, height: b.height, template: echoed,
        fontSize: round1(line.size), align: centred ? "center" : "left", whiteout: false,
        fontWeight: line.bold ? "bold" : undefined,
      }, t, "revision shown on this page");
      continue;
    }

    // label on one line, its value on the line below ("Document No:" / "MZ-010-...")
    const labelHere = matchLabel(t);
    if (labelHere && !labelHere.placement) {
      const next = lines[li + 1];
      if (next && !seen.has(li + 1) && Math.abs(next.y - line.y) > 4 && line.y - next.y < line.size * 3.2 && !matchLabel(next.text)) {
        seen.add(li + 1);
        const nb = { x: next.x - 40, y: next.y - next.size * 0.3, width: next.w + 80, height: next.size * 1.35 };
        out.clear.push({ pages: [pageNo], x: round1(next.x - 1), y: round1(nb.y), width: round1(next.w + 2), height: round1(nb.height) });
        addField({
          x: round1(nb.x), y: round1(nb.y), width: round1(nb.width), height: round1(nb.height),
          source: labelHere.source, fontSize: round1(next.size), align: Math.abs(next.x + next.w / 2 - pageMid) < pg.width * 0.09 ? "center" : "left",
          whiteout: false,
        }, t, "text below label");
      }
    }
  }

  // ---------- {QRCODE} placeholder (cell text) ----------
  for (const cell of cells) {
    if (/\{\s*qr\s*code\s*\}/i.test(cell.text)) {
      const side = Math.min(cell.w, cell.h) - 8;
      out.clear.push({ pages: [pageNo], x: round1(cell.x + 2), y: round1(cell.y + 2), width: round1(cell.w - 4), height: round1(cell.h - 4) });
      out.fields.push({
        pages: [pageNo], type: "qrcode", x: round1(cell.x + (cell.w - side) / 2), y: round1(cell.y + (cell.h - side) / 2),
        width: round1(side), height: round1(side), template: "{document.document_number}|{revision.revision_code}", whiteout: false,
      });
      out.mapped.push({ page: pageNo, label: "{QRCODE}", source: "QR code (document number + revision)", how: "placeholder box" });
    }
  }

  // ---------- sample-value matching (needs a sample document) ----------
  if (sample && sample.values) {
    const joinedBlocks = [];
    // multi-line blocks: consecutive free lines of the same size (wrapped titles)
    let blk = null;
    for (const l of lines) {
      if (blk && Math.abs(blk.lastY - l.y) < l.size * 1.8 && Math.abs(blk.size - l.size) < 0.6 && Math.abs(blk.center - (l.x + l.w / 2)) < pg.width * 0.12) {
        blk.text += " " + l.text; blk.lastY = l.y; blk.minY = l.y; blk.lines.push(l);
        blk.x = Math.min(blk.x, l.x); blk.x2 = Math.max(blk.x2, l.x2);
      } else {
        if (blk) joinedBlocks.push(blk);
        blk = { text: l.text, lastY: l.y, topY: l.y, minY: l.y, size: l.size, center: l.x + l.w / 2, x: l.x, x2: l.x2, bold: l.bold, lines: [l] };
      }
    }
    if (blk) joinedBlocks.push(blk);

    for (const b of joinedBlocks) {
      const hit = sample.values.find((v) => v.text.length >= 8 && squash(v.text) === squash(b.text));
      if (!hit) continue;
      // skip when an earlier rule already handled these lines
      if (out.fields.some((f) => f.source === hit.source && Math.abs(f.y - (b.minY - 4)) < 30 && f.pages[0] === pageNo)) continue;
      const height = (b.topY - b.minY) + b.size * 1.5;
      const width = Math.max(b.x2 - b.x, 200);
      for (const l of b.lines) out.clear.push({ pages: [pageNo], x: round1(l.x - 1), y: round1(l.y - l.size * 0.3), width: round1(l.w + 2), height: round1(l.size * 1.4) });
      addField({
        x: round1(b.center - width / 2 - 20), y: round1(b.minY - b.size * 0.3), width: round1(width + 40), height: round1(height),
        source: hit.source, fontSize: round1(b.size), minFontSize: 6, align: "center", wrap: true,
        maxLines: Math.max(b.lines.length, 2), fontWeight: b.bold ? "bold" : undefined, whiteout: false,
      }, b.text.slice(0, 40) + (b.text.length > 40 ? "..." : ""), "matches sample document value");
    }
  }

  // ---------- cells with printed text that are neither labels nor handled ----------
  for (const cell of cells) {
    if (!cell.text || handledCells.has(cell) || tableCells.has(cell)) continue;
    if (matchLabel(cell.text) || SEGMENT_LABELS.some((s) => s.re.test(norm(cell.text)))) continue;
    if (/\{\s*qr\s*code\s*\}/i.test(cell.text)) continue;

    // a revision mentioned inside a cell ("Rev. A of 4"): it must follow the document's revision on every page
    const singleLine = cell.items.length > 0 && new Set(cell.items.map((i) => Math.round(i.y))).size === 1;
    const cellEcho = singleLine && (cell.text.length <= 60 || sampleRev) ? echoRevision(cell.text, sampleRev) : null;
    if (cellEcho) {
      clearCellText(out, pageNo, cell);
      const size = valueFont(cell, 9);
      addField(Object.assign({}, cellInner(cell), {
        template: cellEcho, fontSize: size, minFontSize: 5, align: cell.tx1 - cell.x > 6 && (cell.x + cell.w - cell.tx2) > 6 && Math.abs((cell.tx1 + cell.tx2) / 2 - (cell.x + cell.w / 2)) < cell.w * 0.12 ? "center" : "left",
        wrap: true, maxLines: 1, whiteout: false, fontWeight: cell.bold ? "bold" : undefined,
      }), cell.text.slice(0, 40), "revision shown in this cell");
      continue;
    }
    // sample-value match inside cells
    if (sample && sample.values) {
      const hit = sample.values.find((v) => v.text.length >= 8 && squash(v.text) === squash(cell.text));
      if (hit && !out.fields.some((f) => f.source === hit.source && f.pages[0] === pageNo && Math.abs(f.x - (cell.x + 2)) < 4 && Math.abs(f.y - (cell.y + 2)) < 4)) {
        const size = valueFont(cell, 9);
        addField(Object.assign({}, cellInner(cell), {
          source: hit.source, fontSize: size, minFontSize: 5, align: "center", wrap: true,
          maxLines: fitMaxLines(cell.h - 4, size), fontWeight: cell.bold ? "bold" : undefined,
        }), cell.text.slice(0, 40), "matches sample document value");
      }
    }
  }

  return { cells, out };
}

// ----------------------------------------------------------------------
// PUBLIC API
// ----------------------------------------------------------------------

// sampleData = getCoverPageData() result of ONE real document (optional)
function sampleFromData(data) {
  if (!data) return null;
  const v = [];
  const push = (source, value) => { if (value) v.push({ source, text: String(value) }); };
  push("document.title", data.document && data.document.title);
  push("document.document_number", data.document && data.document.document_number);
  push("document.customer_document_number", data.document && data.document.customer_document_number);
  push("document.vendor_document_number", data.document && data.document.vendor_document_number);
  push("project.project_name", data.project && data.project.project_name);
  push("project.client_name", data.project && data.project.client_name);
  return { values: v, custom: (data && data.custom) || {}, revision: (data.revision && data.revision.revision_code) || null };
}

async function analyzeTemplate(pdfBytes, options = {}) {
  const pdfjs = await loadPdfjs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    verbosity: 0,
    isEvalSupported: false,
  });
  const doc = await loadingTask.promise;

  const sample = options.sample ? sampleFromData(options.sample) : null;
  const totalPages = doc.numPages;

  const config = { layout_config: { clear_regions: [], strip_annotations: true, analyzed: true }, field_mappings: [], table_mappings: [], logo_config: [] };
  const report = { pages: totalPages, mapped: [], kept_as_printed: [], needs_review: [], custom_fields: [], warnings: [] };
  const pageSummaries = [];

  for (let n = 1; n <= totalPages; n++) {
    const page = await doc.getPage(n);
    const pg = await readPage(pdfjs, page);
    const { cells, out } = analyzePage(n, pg, totalPages, sample);

    config.field_mappings.push(...out.fields);
    config.table_mappings.push(...out.tables);
    config.layout_config.clear_regions.push(...out.clear);
    report.mapped.push(...out.mapped);
    report.kept_as_printed.push(...out.kept);
    report.needs_review.push(...out.unmapped);
    report.custom_fields.push(...out.custom);
    pageSummaries.push({ page: n, width: round1(pg.width), height: round1(pg.height), cells: cells.length, fields: out.fields.length, tables: out.tables.length });
    page.cleanup();
  }

  // Link custom fields to the document's own MDR columns: the template prints a sample value
  // ("LNG19-00079" under Contract No.); the column of the sample document that holds the SAME value
  // is the source ("company_project_code_picklist") - no naming rules needed.
  if (sample && sample.custom) {
    const norm2 = (x) => String(x == null ? "" : x).replace(/\s+/g, "").toLowerCase();
    const entries = Object.entries(sample.custom).filter(([, v]) => norm2(v).length >= 2);
    for (const field of config.field_mappings) {
      if (!field.source || field.source.indexOf("custom.") !== 0 || !field.default) continue;
      const wanted = slugWords(field.source.slice(7));
      const hits = entries.filter(([, v]) => norm2(v) === norm2(field.default));
      if (!hits.length) continue;
      const best = hits.find(([k]) => slugWords(k).some((w) => wanted.includes(w))) || hits[0];
      const label = field.source;
      field.source = "custom." + best[0];
      report.custom_fields.forEach((c) => { if (c.source === label) { c.source = field.source; c.linked_to_mdr_column = best[0]; } });
    }
  }

  // identical consecutive fields on several pages -> one field with pages [1,2,3]
  config.field_mappings = mergeAcrossPages(config.field_mappings);
  config.table_mappings = mergeTablesAcrossPages(config.table_mappings);
  config.layout_config.clear_regions = mergeClearRegions(config.layout_config.clear_regions);

  if (!config.field_mappings.length && !config.table_mappings.length) {
    report.warnings.push("No labelled fields or revision tables were recognised. The PDF may be a scan (no text) or use wording not yet in the dictionary.");
  }
  await loadingTask.destroy();
  return { config, report, pages: pageSummaries };
}

function sig(o, skip) {
  const c = Object.assign({}, o);
  delete c.pages;
  for (const k of skip || []) delete c[k];
  return JSON.stringify(c);
}

function mergeAcrossPages(fields) {
  const map = new Map();
  for (const f of fields) {
    const k = sig(f);
    if (map.has(k)) map.get(k).pages.push(f.pages[0]);
    else map.set(k, Object.assign({}, f, { pages: f.pages.slice() }));
  }
  return [...map.values()];
}

function mergeTablesAcrossPages(tables) {
  const map = new Map();
  for (const t of tables) {
    const k = sig(t);
    if (map.has(k)) map.get(k).pages.push(t.pages[0]);
    else map.set(k, Object.assign({}, t, { pages: t.pages.slice() }));
  }
  return [...map.values()];
}

function mergeClearRegions(regions) {
  const map = new Map();
  for (const r of regions) {
    const k = sig(r);
    if (map.has(k)) { const e = map.get(k); for (const p of r.pages) if (!e.pages.includes(p)) e.pages.push(p); }
    else map.set(k, Object.assign({}, r, { pages: r.pages.slice() }));
  }
  return [...map.values()];
}

async function _debug(pdfjs, page) {
  const pg = await readPage(pdfjs, page);
  const cells = buildCells(pg);
  assignText(cells, pg.items);
  return { pg, cells };
}

module.exports = { _debug, analyzeTemplate, LABELS, COLUMN_LABELS, SEGMENT_LABELS };
