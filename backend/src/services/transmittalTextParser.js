'use strict';

// ======================================================================
// Customer transmittal text -> header + document rows   (pure functions)
//
// The old extractor was written for ONE customer's layout.  Every customer prints
// transmittals differently, so this module works the other way round:
//
//   * ROWS   - the register already knows every document number of the project.  Look for
//              those numbers in the PDF text (case, hyphen look-alikes and spaces ignored)
//              and read revision / response code from the text next to each hit.
//   * HEADER - transmittal number and date are found from their LABELS in several wordings.
//
// extractDocumentRows() of pdfAnalysisService (the old layout-specific reader) is still used
// and merged, so documents that are not in the register yet are still listed.
// ======================================================================

const { looseKey, normalizeDocNumber } = require('./docNumberUtil');
const { dateValue, normalizeCode } = require('./mdrRevisionParser');

// upper-case letters+digits only, with a map back to the original text positions
function looseIndex(text) {
  let loose = '';
  const map = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = normalizeDocNumber(text[i]);
    if (/^[A-Z0-9]$/.test(ch)) { loose += ch; map.push(i); }
  }
  return { loose, map };
}

function lineStart(text, pos) {
  const i = text.lastIndexOf('\n', pos);
  return i < 0 ? 0 : i + 1;
}

function lineEnd(text, pos) {
  const i = text.indexOf('\n', pos);
  return i < 0 ? text.length : i;
}

// knownDocs: [{ id, document_number, customer_document_number, vendor_document_number }]
// -> [{ doc, key, start, end }]   one hit per document (first occurrence in the document list)
function findKnownDocuments(text, knownDocs) {
  const { loose, map } = looseIndex(text);
  const hits = [];
  const seen = new Set();

  for (const doc of knownDocs) {
    // the customer's own number is what a customer transmittal prints; fall back to ours
    const keys = [doc.customer_document_number, doc.document_number, doc.vendor_document_number]
      .map(looseKey)
      .filter((k) => k && k.length >= 6);
    for (const key of [...new Set(keys)]) {
      const at = loose.indexOf(key);
      if (at < 0) continue;
      // a shorter number must not hit inside a longer one (…-A4 inside …-A44)
      let ok = true;
      for (const other of knownDocs) {
        if (other === doc) continue;
        const ok2 = looseKey(other.customer_document_number || other.document_number);
        if (ok2 && ok2.length > key.length && ok2.indexOf(key) >= 0 && loose.indexOf(ok2) >= 0 && loose.indexOf(ok2) <= at && at < loose.indexOf(ok2) + ok2.length) ok = false;
      }
      if (!ok) continue;
      const start = map[at];
      const end = map[at + key.length - 1] + 1;
      if (seen.has(doc.id + ':' + start)) continue;
      seen.add(doc.id + ':' + start);
      hits.push({ doc, key, start, end });
      break;
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

function responseFrom(region) {
  let m;
  if ((m = /\bCODE[\s:_-]*(0?[0-9]{1,2}|[A-D])\b/i.exec(region))) return normalizeCode('CODE-' + m[1]);
  if ((m = /\b(?:status|response|purpose|action)\s*[:\-]\s*([A-Za-z][A-Za-z ]{2,40})/i.exec(region))) return m[1].trim().toUpperCase();
  if (/approved\s+(?:with|as)\s+(?:comments?|noted)/i.test(region)) return 'APPROVED WITH COMMENTS';
  if (/\bnot\s+approved\b|\brejected\b/i.test(region)) return 'REJECTED';
  if (/\bfor\s+approval\b/i.test(region)) return 'FOR APPROVAL';
  if (/\bfor\s+review\b/i.test(region)) return 'FOR REVIEW';
  if (/\bfor\s+information\b|\bfor\s+info\b/i.test(region)) return 'FOR INFORMATION';
  if (/\bapproved\b/i.test(region)) return 'APPROVED';
  if ((m = /\s([ACI])\s*$/.exec(region.trim()))) return m[1];
  return null;
}

function revisionFrom(before, after) {
  let m;
  if ((m = /\brev(?:ision)?\.?\s*[:\-]?\s*([A-Z0-9]{1,3})\b/i.exec(after))) return m[1].toUpperCase();
  if ((m = /^\s*([A-Z]{1,2}|\d{1,2})(?=\s|$)/.exec(after))) return m[1].toUpperCase();
  if ((m = /\brev(?:ision)?\.?\s*[:\-]?\s*([A-Z0-9]{1,3})\b/i.exec(before))) return m[1].toUpperCase();
  return null;
}

function extractKnownDocumentRows(text, knownDocs) {
  const hits = findKnownDocuments(text, knownDocs);
  const rows = [];
  hits.forEach((hit, index) => {
    const ls = lineStart(text, hit.start);
    const nextLs = index + 1 < hits.length ? lineStart(text, hits[index + 1].start) : text.length;
    // the row = its own line plus wrapped continuation lines, never into the next document
    const regionEnd = Math.min(nextLs, hit.end + 600);
    const region = text.slice(ls, regionEnd);
    const before = text.slice(ls, hit.start);
    const rest = text.slice(hit.end, lineEnd(text, hit.end));
    const afterAll = text.slice(hit.end, regionEnd);

    let revision = revisionFrom(before, rest + ' ' + afterAll.slice(rest.length));
    // the response code is usually the last thing on the document's own line
    let purpose = responseFrom(rest.replace(/\s+/g, ' ')) || responseFrom(region.replace(/\s+/g, ' '));
    let description = rest.replace(/^\s*(?:rev(?:ision)?\.?\s*[:\-]?\s*)?(?:[A-Z]{1,2}|\d{1,2})(?=\s)/i, '').replace(/\s+/g, ' ').trim().slice(0, 240);

    // some PDFs print a wrapped row with its revision + first description line ABOVE the number
    if (!revision && ls > 0) {
      const prevEnd = ls - 1;
      const prevStart = lineStart(text, Math.max(prevEnd - 1, 0));
      const prev = text.slice(prevStart, prevEnd);
      const pm = /^\s*([A-Z]{1,2}|\d{1,2})\s{2,}(\S.*)$/.exec(prev);
      if (pm && !hits.some((h) => h.start >= prevStart && h.start < prevEnd) && !/\brev\b/i.test(prev)) {
        revision = pm[1].toUpperCase();
        description = (pm[2].trim() + ' ' + description).replace(/\s+/g, ' ').trim().slice(0, 240);
      }
    }
    description = description.replace(/\s+\S+\s+[ACI]$/, '').replace(/\s+(?:CODE[\s:_-]*\w{1,2})$/i, '').trim();
    const lead = /^\s*(\d{1,3})\b/.exec(before);

    rows.push({
      item_number: lead ? Number(lead[1]) : rows.length + 1,
      document_number: text.slice(hit.start, hit.end).replace(/\s+/g, ' ').trim(),
      revision: revision || '',
      description,
      quantity_or_nature: '',
      purpose_code: purpose || '',
      matched_document_id: hit.doc.id,
      found_by: 'REGISTER_NUMBER',
    });
  });
  return rows;
}

// old layout-specific rows + rows found by register numbers (register hit wins)
function mergeRows(oldRows, knownRows) {
  const byKey = new Map();
  for (const row of oldRows || []) byKey.set(looseKey(row.document_number), Object.assign({ found_by: 'LAYOUT' }, row));
  for (const row of knownRows || []) {
    const key = looseKey(row.document_number);
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, row); continue; }
    byKey.set(key, Object.assign({}, prev, {
      revision: prev.revision || row.revision,
      purpose_code: prev.purpose_code || row.purpose_code,
      description: prev.description || row.description,
      matched_document_id: row.matched_document_id,
    }));
  }
  return [...byKey.values()];
}

// -> document id when exactly ONE register document has this number, otherwise null (never guess)
function matchDocumentId(printedNumber, knownDocs) {
  const key = looseKey(printedNumber);
  if (!key) return null;
  for (const field of ['customer_document_number', 'document_number', 'vendor_document_number']) {
    const found = knownDocs.filter((d) => looseKey(d[field]) === key);
    if (found.length === 1) return found[0].id;
    if (found.length > 1) return null;
  }
  return null;
}

// ----------------------------------------------------------------------
// header
// ----------------------------------------------------------------------

const DATE_TOKEN = /(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/. ](?:[A-Za-z]{3,9}|\d{1,2})[-/. ,]+\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})/;

function extractHeaderGeneric(text, dateOrder = 'DMY') {
  const flat = String(text || '').replace(/[\u2010-\u2015\u2212]/g, '-');
  const head = flat.slice(0, 3500);
  let reference = null;
  let m;

  const refPatterns = [
    /transmittal\s*(?:no\.?|number|ref(?:erence)?\.?|#)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-/_.]{2,40})/i,
    /\b(?:our|your)?\s*ref(?:erence)?\.?\s*(?:no\.?|number)?\s*[:.]\s*([A-Z0-9][A-Z0-9\-/_.]{2,40})/i,
    /\b(ADNOC-[A-Z0-9-]{2,30}|T-\d{5,}-[A-Z0-9-]+)\b/,
  ];
  for (const re of refPatterns) {
    m = re.exec(head);
    if (m && /\d/.test(m[1])) { reference = m[1].replace(/[.,;:]+$/, ''); break; }
  }

  let date = null;
  const labelled = /(?:transmittal\s+date|date\s+of\s+(?:issue|transmittal)|issue\s+date|dated?)\s*[:.]?\s*/gi;
  let lm;
  while ((lm = labelled.exec(head))) {
    const after = head.slice(lm.index + lm[0].length, lm.index + lm[0].length + 30);
    const t = DATE_TOKEN.exec(after);
    if (t && after.indexOf(t[1]) <= 3) { date = dateValue(t[1].replace(/\s+/g, ' ').trim(), dateOrder); if (date) break; }
  }
  if (!date) {
    const t = DATE_TOKEN.exec(head);
    if (t) date = dateValue(t[1].replace(/\s+/g, ' ').trim(), dateOrder);
  }

  const project = /project\s*(?:name)?\s*[:.]\s*(.+?)(?=\s{2,}|\n|attn|ref\b|$)/i.exec(head);
  const subject = /subject\s*[:.]\s*(.+?)(?=\n|$)/i.exec(head);
  const firstLine = head.split('\n').map((l) => l.trim()).find((l) => /[A-Za-z]{4,}/.test(l) && l === l.toUpperCase() && l.length <= 90);

  return {
    customer_name: firstLine || null,
    project_name: project ? project[1].trim() : null,
    transmittal_subject: subject ? subject[1].trim() : null,
    transmittal_date: date,
    transmittal_reference: reference,
  };
}

// the layout-specific header wins where it found something; the generic one fills the gaps
function mergeHeaders(specific, generic) {
  const out = Object.assign({}, generic);
  for (const [k, v] of Object.entries(specific || {})) if (v) out[k] = v;
  return out;
}

module.exports = { looseIndex, findKnownDocuments, extractKnownDocumentRows, mergeRows, matchDocumentId, extractHeaderGeneric, mergeHeaders };
