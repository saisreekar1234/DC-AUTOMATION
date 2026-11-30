const fs = require("fs");
const path = require("path");
const { PDFDocument, PDFName, rgb, StandardFonts } = require("pdf-lib");
const pool = require("../config/database");
const projectCoverPageConfigService = require("./projectCoverPageConfigService");

const BACKEND_ROOT = path.resolve(__dirname, "../..");

const TEMPLATE_ROOT = path.resolve(
  process.env.COVER_PAGE_TEMPLATE_ROOT ||
    path.join(BACKEND_ROOT, "templates/cover-pages")
);

// ======================================================
// TEMPLATE LOOKUP
// Order: path saved in DB -> templates/<code> -> legacy template/<code>
// ======================================================

function safeCode(projectCode) {
  return String(projectCode || "").trim().replace(/[^a-zA-Z0-9.-]+/g, "");
}

function resolveTemplatePath(projectCode, savedPath) {
  const candidates = [];
  if (savedPath) {
    candidates.push(
      path.isAbsolute(savedPath) ? savedPath : path.resolve(BACKEND_ROOT, savedPath)
    );
  }
  candidates.push(path.join(TEMPLATE_ROOT, safeCode(projectCode), "cover-page.pdf"));
  // legacy folder name used in some uploads ("template" instead of "templates")
  candidates.push(path.join(BACKEND_ROOT, "template/cover-pages", safeCode(projectCode), "cover-page.pdf"));

  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    const error = new Error(
      `Cover page template file not found for project ${projectCode}. Looked in:\n` +
        candidates.join("\n")
    );
    error.statusCode = 409;
    throw error;
  }
  return found;
}

// ======================================================
// HELPERS
// ======================================================

function formatDate(value, format) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const mon = d.toLocaleString("en-GB", { month: "short" });
  if (format === "DD-MMM-YYYY") return `${dd}-${mon}-${d.getFullYear()}`;
  if (format === "DD/MM/YYYY") return `${dd}/${mm}/${d.getFullYear()}`;
  return `${dd}-${mm}-${d.getFullYear()}`; // default DD-MM-YYYY (matches ADNOC sheets)
}

function initials(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase())
    .join("");
}

function text(value, fallback = "") {
  return value === null || value === undefined || value === "" ? fallback : String(value);
}

function getByPath(root, source) {
  return String(source || "")
    .split(".")
    .reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), root);
}

function valueForSource(field, data, ctx) {
  // static label typed in the designer (e.g. "PRP'D") - no database source
  if (field.text !== undefined && field.text !== null && !field.source) return String(field.text);

  // Text with data inside, e.g. "Appendix 1 - {document.title} ............. 4"
  if (field.template) {
    return String(field.template).replace(/\{([^}]+)\}/g, (match, key) =>
      text(getByPath(data, key.trim()))
    );
  }

  const source = field.source || "";
  let value = getByPath(data, source);
  if (source === "computed.page_label") value = `${ctx.pageNumber} of ${ctx.totalPages}`;
  if (source === "computed.total_pages") value = ctx.totalPages;
  if (source === "computed.page_number") value = ctx.pageNumber;
  if (/date$/.test(source)) value = formatDate(value, field.dateFormat);
  if (field.format === "initials") value = initials(value);
  if (field.format === "uppercase") value = text(value).toUpperCase();
  return text(value, field.emptyText ?? "");
}

// shrink font until the text fits the box instead of overflowing
function fitSize(font, value, size, maxWidth, minSize = 5) {
  let s = size;
  while (s > minSize && font.widthOfTextAtSize(value, s) > maxWidth) s -= 0.25;
  return s;
}

function drawFitted(page, font, value, { x, y, width, size, align, minSize }) {
  if (!value) return;
  const s = fitSize(font, value, size, width, minSize);
  const w = font.widthOfTextAtSize(value, s);
  let drawX = x;
  if (align === "center") drawX = x + Math.max(0, (width - w) / 2);
  if (align === "right") drawX = x + Math.max(0, width - w);
  page.drawText(value, { x: drawX, y, size: s, font, color: rgb(0, 0, 0) });
}

// Wrap long text onto several lines, vertically centred inside the box
// (x, y = bottom-left of the box, width, height). Font shrinks only if the
// text still does not fit in maxLines.
function wrapLines(font, value, size, maxWidth) {
  const words = String(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";

  for (const word of words) {
    const test = line ? line + " " + word : word;
    if (!line || font.widthOfTextAtSize(test, size) <= maxWidth) {
      line = test;
    } else {
      lines.push(line);
      line = word;
    }
  }

  if (line) lines.push(line);
  return lines;
}

function drawWrapped(page, font, value, opts) {
  if (!value) return;

  const { x, y, width, height, align } = opts;
  const maxLines = Number(opts.maxLines || 2);
  const minSize = Number(opts.minSize || 5);
  let size = Number(opts.size || 8);
  let lines = wrapLines(font, value, size, width);

  const tooWide = (ls) => ls.some((l) => font.widthOfTextAtSize(l, size) > width);

  while ((lines.length > maxLines || tooWide(lines)) && size > minSize) {
    size -= 0.25;
    lines = wrapLines(font, value, size, width);
  }

  const lineGap = Number(opts.lineHeight || 1.2) * size;
  let baseline = y + height / 2 + ((lines.length - 1) * lineGap) / 2 - size * 0.35;

  for (const line of lines) {
    const w = font.widthOfTextAtSize(line, size);
    let drawX = x;
    if (align === "center") drawX = x + Math.max(0, (width - w) / 2);
    if (align === "right") drawX = x + Math.max(0, width - w);

    page.drawText(line, { x: drawX, y: baseline, size, font, color: rgb(0, 0, 0) });
    baseline -= lineGap;
  }
}

function whiteout(page, { x, y, width, height }, pad = 1) {
  page.drawRectangle({
    x: x - pad,
    y: y - pad - 1,
    width: width + pad * 2,
    height: height + pad * 2,
    color: rgb(1, 1, 1),
  });
}

function resolveUploadPath(p) {
  if (!p) return null;
  const abs = path.isAbsolute(p) ? p : path.resolve(BACKEND_ROOT, p);
  return fs.existsSync(abs) ? abs : null;
}

async function embedImage(pdfDoc, filePath, cache) {
  const abs = resolveUploadPath(filePath);
  if (!abs) return null;
  if (cache.has(abs)) return cache.get(abs);
  const bytes = fs.readFileSync(abs);
  const img = /\.jpe?g$/i.test(abs) ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
  cache.set(abs, img);
  return img;
}

// ======================================================
// OPTIONAL COLUMNS
// Some databases have not run every migration (migration 010 adds
// legacy_metadata / company_feed_document_number). We check once and fall
// back to NULL instead of crashing with a 500 error.
// ======================================================

let documentColumnsCache = null;

async function getDocumentColumns() {
  if (documentColumnsCache) return documentColumnsCache;

  const result = await pool.query(
    "SELECT column_name FROM information_schema.columns " +
      "WHERE table_name = 'documents' AND table_schema = current_schema()"
  );

  documentColumnsCache = new Set(result.rows.map((r) => r.column_name));
  return documentColumnsCache;
}

// ======================================================
// DATA  (all from PostgreSQL - nothing invented)
// ======================================================

const ROLE_BUCKETS = [
  ["approved_by", (r) => r.includes("approv")],
  ["reviewed_by", (r) => r.includes("check") || r.includes("review")],
  ["prepared_by", (r) => r.includes("prep")],
];

async function getCoverPageData(documentId) {
  const docColumns = await getDocumentColumns();

  const legacySelect = docColumns.has("legacy_metadata")
    ? "d.legacy_metadata"
    : "NULL::jsonb AS legacy_metadata";

  const feedSelect = docColumns.has("company_feed_document_number")
    ? "d.company_feed_document_number"
    : "NULL::text AS company_feed_document_number";

  const docRes = await pool.query(
    `SELECT d.id, d.project_id, d.document_number, d.title,
            d.customer_document_number, d.vendor_document_number, d.document_type,
            d.current_revision_id, ${legacySelect}, ${feedSelect},
            p.project_code, p.project_name, p.client_name,
            COALESCE(cr.id, lr.id) AS revision_id,
            COALESCE(cr.revision_code, lr.revision_code) AS current_revision_code,
            COALESCE(cr.revision_stage, lr.revision_stage) AS current_revision_stage,
            COALESCE(cr.status, lr.status) AS current_revision_status,
            COALESCE(cr.issue_purpose, lr.issue_purpose) AS current_issue_purpose,
            COALESCE(cr.revision_date, lr.revision_date) AS current_revision_date
     FROM documents d
     INNER JOIN projects p ON p.id = d.project_id
     LEFT JOIN revisions cr ON cr.id = d.current_revision_id
     LEFT JOIN LATERAL (
        SELECT * FROM revisions r WHERE r.document_id = d.id
        ORDER BY r.sequence_order DESC, r.id DESC LIMIT 1
     ) lr ON TRUE
     WHERE d.id = $1
     LIMIT 1`,
    [documentId]
  );

  if (!docRes.rows.length) {
    const error = new Error("Document not found");
    error.statusCode = 404;
    throw error;
  }
  const document = docRes.rows[0];
  // equipment tag(s) are kept in legacy_metadata (set by the register import)
  const meta = document.legacy_metadata || {};
  document.tags = meta.tags || meta.equipment_tag || "";
  document.doc_class = meta.doc_class || meta.document_class || "";

  const revRes = await pool.query(
    `SELECT r.id, r.revision_code, r.sequence_order, r.revision_stage, r.status,
            r.issue_purpose, r.reason_for_issue, r.revision_date,
            u.name AS submitted_by
     FROM revisions r
     LEFT JOIN users u ON u.id = r.created_by
     WHERE r.document_id = $1
     ORDER BY r.sequence_order ASC, r.id ASC`,
    [documentId]
  );

  // Signatures for every revision (the history table shows them per row)
  let sigRows = [];

  try {
    const sigRes = await pool.query(
      `SELECT ds.revision_id, ds.signature_role, ds.signature_status, ds.signed_by,
              u.name AS signed_by_name,
              us.signature_file_path
       FROM document_signatures ds
       LEFT JOIN users u ON u.id = ds.signed_by
       LEFT JOIN LATERAL (
          SELECT signature_file_path FROM user_signatures
          WHERE user_id = ds.signed_by AND is_active = TRUE
          ORDER BY id DESC LIMIT 1
       ) us ON TRUE
       WHERE ds.document_id = $1
       ORDER BY ds.id ASC`,
      [documentId]
    );
    sigRows = sigRes.rows;
  } catch (error) {
    // 42P01 = table missing, 42703 = column missing (older database)
    if (error.code === "42P01" || error.code === "42703") {
      console.warn("Cover page: signatures skipped (" + error.message + ")");
    } else {
      throw error;
    }
  }

  const byRevision = {};
  for (const s of sigRows) {
    const role = String(s.signature_role || "").toLowerCase();
    const bucket = ROLE_BUCKETS.find(([, test]) => test(role));
    if (!bucket) continue;
    const key = bucket[0];
    byRevision[s.revision_id] = byRevision[s.revision_id] || {};
    if (!byRevision[s.revision_id][key]) {
      byRevision[s.revision_id][key] = {
        name: s.signed_by_name || "",
        signed: String(s.signature_status || "").toUpperCase() === "SIGNED",
        image: s.signature_file_path || null,
      };
    }
  }

  const revisions = revRes.rows.map((r) => ({
    ...r,
    description: r.issue_purpose || r.reason_for_issue || "",
    prepared_by: byRevision[r.id]?.prepared_by?.name || "",
    reviewed_by: byRevision[r.id]?.reviewed_by?.name || "",
    approved_by: byRevision[r.id]?.approved_by?.name || "",
    _sig: byRevision[r.id] || {},
  }));

  const trRes = await pool.query(
    `SELECT ct.customer_name, ct.transmittal_reference, ct.transmittal_date
     FROM customer_transmittal_items cti
     INNER JOIN customer_transmittals ct ON ct.id = cti.transmittal_id
     WHERE cti.document_id = $1
     ORDER BY ct.transmittal_date DESC NULLS LAST, ct.id DESC LIMIT 1`,
    [documentId]
  );

  const currentSig = byRevision[document.revision_id] || {};
  const nameOf = (k) => currentSig[k]?.name || "";

  return {
    document,
    project: {
      project_code: document.project_code,
      project_name: document.project_name,
      client_name: document.client_name,
    },
    revision: {
      revision_code: document.current_revision_code,
      revision_stage: document.current_revision_stage,
      status: document.current_revision_status,
      issue_purpose: document.current_issue_purpose,
      revision_date: document.current_revision_date,
    },
    revisions,
    signatures: {
      prepared_by: nameOf("prepared_by"),
      reviewed_by: nameOf("reviewed_by"),
      approved_by: nameOf("approved_by"),
    },
    latest_transmittal: trRes.rows[0] || null,
  };
}

// ======================================================
// REVISION HISTORY TABLE
//
// Rows are placed into "slots" so the text lands exactly inside the
// template's own grid (rows are not always the same height).
//
//   rowSlots: [ { y: <bottom edge>, height: <h> }, ... ]   oldest revision first
//
// If rowSlots is not given, slots are generated from y / rowHeight / maxRows:
//   direction "up"   : first slot's bottom edge = y, next slots go UP  (ADNOC / Sulzer)
//   direction "down" : first slot's TOP edge   = y, next slots go DOWN
// ======================================================

const DEFAULT_COLUMNS = [
  { key: "revision_code", label: "REV", width: 45, align: "center" },
  { key: "revision_date", label: "DATE", width: 70, align: "center" },
  { key: "description", label: "DESCRIPTION", width: 220 },
];

function buildSlots(table) {
  if (Array.isArray(table.rowSlots) && table.rowSlots.length) {
    return table.rowSlots.map((s) => ({ y: Number(s.y), height: Number(s.height) }));
  }
  const y = Number(table.y ?? 250);
  const h = Number(table.rowHeight ?? 18);
  const n = Number(table.maxRows ?? 8);
  const up = (table.direction || "up") === "up";
  return Array.from({ length: n }, (_, i) => ({
    y: up ? y + h * i : y - h * (i + 1),
    height: h,
  }));
}

async function drawRevisionHistory(pdfDoc, page, fonts, data, table, imageCache) {
  const columns = table.columns?.length ? table.columns : DEFAULT_COLUMNS;
  const x = Number(table.x ?? 45);
  const size = Number(table.bodyFontSize ?? 8);
  const drawGrid = table.drawGrid === true; // templates normally already have the lines
  const slots = buildSlots(table);

  if (table.clearArea) whiteout(page, table.clearArea, 0);

  // Chronological by default (A at the first slot, B next, ...). With the
  // usual "up" layout that puts the oldest revision next to the table header
  // and the newest on top, exactly like the manually-made sheets.
  // If there are more revisions than slots, the LATEST ones are kept.
  // Set "order": "newest_first" to reverse.
  let rows = data.revisions.slice(-slots.length);
  if (table.order === "newest_first") rows = rows.slice().reverse();

  for (let i = 0; i < rows.length; i++) {
    const rev = rows[i];
    const slot = slots[i];
    let cx = x;

    for (const col of columns) {
      const w = Number(col.width);

      if (drawGrid) {
        page.drawRectangle({ x: cx, y: slot.y, width: w, height: slot.height, borderWidth: 0.6, borderColor: rgb(0, 0, 0) });
      }

      const sig = col.signature ? rev._sig?.[col.key] : null;
      const hasSigImage = !!(sig?.signed && sig.image);

      let value = rev[col.key];
      if (/date$/.test(col.key)) value = formatDate(value, col.dateFormat || table.dateFormat);
      if (col.format === "initials") value = initials(value);
      value = text(value);

      // when a signature image is shown, the initials sit on the left half
      const textWidth = hasSigImage ? w * 0.4 : w - 4;
      drawFitted(page, col.bold ? fonts.bold : fonts.regular, value, {
        x: cx + 2,
        y: slot.y + slot.height / 2 - size * 0.35,
        width: textWidth,
        size,
        align: hasSigImage ? "left" : col.align || "left",
        minSize: 5,
      });

      if (hasSigImage) {
        const img = await embedImage(pdfDoc, sig.image, imageCache).catch(() => null);
        if (img) {
          const maxH = Math.min(slot.height - 2, 20);
          const scale = Math.min(maxH / img.height, (w * 0.55) / img.width);
          page.drawImage(img, {
            x: cx + w - img.width * scale - 2,
            y: slot.y + (slot.height - img.height * scale) / 2,
            width: img.width * scale,
            height: img.height * scale,
          });
        }
      }

      cx += w;
    }
  }
}

// ======================================================
// RENDER ONE PAGE  (pure: no DB / no fs - easy to test)
// ======================================================

async function applyOverlayToPage(pdfDoc, page, pageNumber, totalPages, data, config, fonts, imageCache) {
  const ctx = { pageNumber, totalPages };

  // Old values that are baked into the template page (e.g. the previous
  // document's title / rev / table rows) are covered BEFORE new text is drawn.
  // config.layout_config.clear_regions = [{ pages:[1], x, y, width, height }]
  const layout = config.layout_config || {};

  for (const region of layout.clear_regions || []) {
    const regionPages =
      Array.isArray(region.pages) && region.pages.length ? region.pages : [1];

    if (!regionPages.includes(pageNumber) && !regionPages.includes("all")) continue;

    whiteout(
      page,
      {
        x: Number(region.x || 0),
        y: Number(region.y || 0),
        width: Number(region.width || 0),
        height: Number(region.height || 0),
      },
      0
    );
  }

  for (const field of config.field_mappings || []) {
    if (field.enabled === false) continue;
    const pages = Array.isArray(field.pages) && field.pages.length ? field.pages : [1];
    if (!pages.includes(pageNumber) && !pages.includes("all")) continue;

    const box = {
      x: Number(field.x || 0),
      y: Number(field.y || 0),
      width: Number(field.width || 200),
      height: Number(field.height || 14),
    };

    // default: whiteout ON, because templates contain placeholder text
    // such as [DOCUMENT TITLE]. Set "whiteout": false to disable.
    if (field.whiteout !== false) whiteout(page, box);

    const value = valueForSource(field, data, ctx);
    const font = field.fontWeight === "bold" ? fonts.bold : fonts.regular;

    if (field.wrap) {
      // box.y = bottom of the box, box.height = its height
      drawWrapped(page, font, value, {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        size: Number(field.fontSize || 8),
        align: field.align,
        minSize: Number(field.minFontSize || 5),
        maxLines: field.maxLines,
        lineHeight: field.lineHeight,
      });
    } else {
      drawFitted(page, font, value, {
        x: box.x,
        y: box.y,
        width: box.width,
        size: Number(field.fontSize || 8),
        align: field.align,
        minSize: Number(field.minFontSize || 5),
      });
    }
  }

  for (const table of config.table_mappings || []) {
    if (table.enabled === false) continue;
    const pages = Array.isArray(table.pages) && table.pages.length ? table.pages : [1];
    if (!pages.includes(pageNumber) && !pages.includes("all")) continue;
    if (table.type === "revision_history") {
      await drawRevisionHistory(pdfDoc, page, fonts, data, table, imageCache);
    }
  }
}

async function renderCoverPage(templateBytes, data, config) {
  const source = await PDFDocument.load(templateBytes, { ignoreEncryption: true });
  if (!source.getPageCount()) throw new Error("Cover page template contains no pages");

  // IMPORTANT: never draw on + save the loaded template directly.
  // Templates exported by some tools contain objects with a non-zero
  // generation number (e.g. "200 1 obj"). pdf-lib re-saves those wrongly and
  // the output PDF is corrupt ("Couldn't find trailer dictionary"). Copying
  // the pages into a brand-new document renumbers every object cleanly.
  const pdfDoc = await PDFDocument.create();
  const copied = await pdfDoc.copyPages(source, source.getPageIndices());
  copied.forEach((p) => pdfDoc.addPage(p));
  const pages = pdfDoc.getPages();

  // Yellow highlights and form fields are annotations. They are drawn ABOVE the
  // page, so a white box cannot hide them. Remove them (set
  // layout_config.strip_annotations to false to keep them).
  if ((config.layout_config || {}).strip_annotations !== false) {
    pages.forEach((p) => p.node.delete(PDFName.of("Annots")));
  }

  const fonts = {
    regular: await pdfDoc.embedFont(StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
  };
  const imageCache = new Map();

  for (let i = 0; i < pages.length; i++) {
    await applyOverlayToPage(pdfDoc, pages[i], i + 1, pages.length, data, config, fonts, imageCache);
  }
  return pdfDoc;
}

// ======================================================
// PUBLIC API
// ======================================================

async function buildCoverPage(documentId) {
  const data = await getCoverPageData(documentId);
  const config = await projectCoverPageConfigService.getActiveConfig(data.document.project_id);
  if (!config) {
    const error = new Error(`No cover page template configured for project ${data.project.project_code}`);
    error.statusCode = 409;
    throw error;
  }
  const templatePath = resolveTemplatePath(data.project.project_code, config.template?.template_file_path);
  const pdfDoc = await renderCoverPage(fs.readFileSync(templatePath), data, config);
  return { pdfDoc, data };
}

async function generateCoverPage(documentId, res) {
  const { pdfDoc, data } = await buildCoverPage(documentId);
  const bytes = await pdfDoc.save();
  const name = String(data.document.document_number || documentId).replace(/[^\w.-]+/g, "_");
  const rev = String(data.revision.revision_code || "").replace(/[^\w.-]+/g, "_");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="cover-${name}${rev ? "-Rev" + rev : ""}.pdf"`);
  res.send(Buffer.from(bytes));
}

// Many documents -> ONE merged PDF (cover pages one after another).
// A failure on one document does not stop the rest; failures are returned.
// (Access control is done by the controller before calling this.)
async function generateBulkCoverPages(documentIds) {
  const merged = await PDFDocument.create();
  const failures = [];
  let count = 0;

  for (const id of documentIds) {
    try {
      const { pdfDoc } = await buildCoverPage(id);
      const copied = await merged.copyPages(pdfDoc, pdfDoc.getPageIndices());
      copied.forEach((p) => merged.addPage(p));
      count++;
    } catch (error) {
      failures.push({ document_id: id, error: error.message });
    }
  }

  return { bytes: count ? await merged.save() : null, count, failures };
}

module.exports = {
  getCoverPageData,
  generateCoverPage,
  generateBulkCoverPages,
  renderCoverPage,
  resolveTemplatePath,
};
