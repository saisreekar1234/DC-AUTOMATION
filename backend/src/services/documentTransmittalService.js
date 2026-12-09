'use strict';

// Adds the LATEST customer transmittal (and the latest Sulzer submission) to every document of
// the register, so the Documents page shows one current transmittal per document instead of a
// history.  Two sources are combined and the newer one wins:
//
//   1. uploaded customer transmittal PDFs   (customer_transmittal_items + customer_transmittals)
//   2. the revision history imported from the MDR / VDRL  (revisions.customer_transmittal_number ...)
//
// Matching is done on a "loose" document number (case, hyphen look-alikes, spaces ignored) and
// works across register replacements: an uploaded transmittal keeps pointing at the right
// document even after the MDR was imported again (which creates new document rows).

const pool = require('../config/database');
const { looseKey } = require('./docNumberUtil');

function ymd(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  }
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return m ? m[1] : null;
}

function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

// ---------------------------------------------------------------------------
// pure part (unit-tested)
// ---------------------------------------------------------------------------

function latestFromRevisions(revisions) {
  const list = (revisions || []).slice().sort((a, b) => (Number(a.sequence_order) || 0) - (Number(b.sequence_order) || 0) || Number(a.id) - Number(b.id));
  let customer = null;
  let submission = null;
  for (const r of list) {
    if (r.customer_transmittal_number || r.customer_returned_date) customer = r;
    if (r.transmittal_number || r.submitted_date) submission = r;
  }
  return { customer, submission, count: list.length };
}

function pickLatestItem(items) {
  let best = null;
  let bestKey = '';
  for (const item of items) {
    const key = (ymd(item.transmittal_date) || ymd(item.uploaded_at) || '') + '|' + String(item.transmittal_id || 0).padStart(10, '0') + '|' + String(item.id || 0).padStart(10, '0');
    if (!best || key > bestKey) { best = item; bestKey = key; }
  }
  return best;
}

function latestFields(revisions, items) {
  const fromRev = latestFromRevisions(revisions);
  const item = items && items.length ? pickLatestItem(items) : null;

  const out = {
    latest_customer_transmittal_reference: null,
    latest_customer_transmittal_date: null,
    latest_customer_revision: null,
    latest_customer_response_code: null,
    latest_customer_response_type: null,
    latest_customer_response_processed: null,
    latest_customer_revision_match_status: null,
    latest_customer_transmittal_source: null,
    latest_sulzer_transmittal_number: null,
    latest_sulzer_submission_date: null,
    latest_sulzer_submission_revision: null,
    revision_history_count: fromRev.count,
  };

  const reg = fromRev.customer;
  const regDate = reg ? ymd(reg.customer_returned_date) : null;
  const upDate = item ? (ymd(item.transmittal_date) || ymd(item.uploaded_at)) : null;

  const useUpload = item && (!reg || (upDate || '') >= (regDate || ''));

  if (useUpload) {
    out.latest_customer_transmittal_reference = item.transmittal_reference || null;
    out.latest_customer_transmittal_date = upDate;
    out.latest_customer_revision = item.customer_revision || null;
    out.latest_customer_response_code = item.purpose_code || null;
    out.latest_customer_response_type = item.response_type || null;
    out.latest_customer_response_processed = Boolean(item.response_processed);
    out.latest_customer_revision_match_status = item.revision_match_status || null;
    out.latest_customer_transmittal_source = 'UPLOADED_TRANSMITTAL';
  } else if (reg) {
    out.latest_customer_transmittal_reference = reg.customer_transmittal_number || null;
    out.latest_customer_transmittal_date = regDate;
    out.latest_customer_revision = reg.revision_code || null;
    out.latest_customer_response_code = reg.approval_code || null;
    out.latest_customer_response_type = null;
    out.latest_customer_response_processed = null;
    out.latest_customer_revision_match_status = null;
    out.latest_customer_transmittal_source = 'REGISTER';
  }

  const sub = fromRev.submission;
  if (sub) {
    out.latest_sulzer_transmittal_number = sub.transmittal_number || null;
    out.latest_sulzer_submission_date = ymd(sub.submitted_date);
    out.latest_sulzer_submission_revision = sub.revision_code || null;
  }
  return out;
}

// documents: rows as returned by getDocuments*(); revisions / items: raw rows of the two queries
function mergeLatest(documents, revisions, items) {
  const revByDoc = new Map();
  for (const r of revisions) {
    if (!revByDoc.has(r.document_id)) revByDoc.set(r.document_id, []);
    revByDoc.get(r.document_id).push(r);
  }

  // loose number -> documents of the same project
  const index = new Map();
  for (const d of documents) {
    for (const value of [d.customer_document_number, d.document_number, d.vendor_document_number]) {
      const key = looseKey(value);
      if (!key) continue;
      const k = d.project_id + '|' + key;
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(d.id);
    }
  }

  const itemsByDoc = new Map();
  const add = (docId, item) => {
    if (!itemsByDoc.has(docId)) itemsByDoc.set(docId, new Map());
    itemsByDoc.get(docId).set(item.id, item);
  };
  const ids = new Set(documents.map((d) => d.id));
  for (const item of items) {
    if (item.document_id && ids.has(item.document_id)) add(item.document_id, item);
    const key = looseKey(item.customer_document_number);
    if (!key) continue;
    const hit = index.get(item.project_id + '|' + key);
    if (hit) for (const docId of hit) add(docId, item);
  }

  return documents.map((d) => Object.assign({}, d, latestFields(revByDoc.get(d.id) || [], itemsByDoc.has(d.id) ? [...itemsByDoc.get(d.id).values()] : [])));
}

// ---------------------------------------------------------------------------
// database part
// ---------------------------------------------------------------------------

async function attachLatestTransmittals(documents) {
  if (!documents || !documents.length) return documents || [];

  const ids = documents.map((d) => d.id);
  const projectIds = [...new Set(documents.map((d) => d.project_id))];

  const revisions = await pool.query(
    'SELECT id, document_id, revision_code, sequence_order, revision_date, submitted_date, customer_returned_date, transmittal_number, customer_transmittal_number, approval_code FROM revisions WHERE document_id = ANY($1::int[])',
    [ids]
  );

  let items = { rows: [] };
  try {
    items = await pool.query(
      "SELECT cti.id, cti.document_id, cti.customer_document_number, cti.customer_revision, cti.purpose_code, cti.response_type, cti.response_processed, cti.revision_match_status, ct.id AS transmittal_id, ct.project_id, ct.transmittal_reference, ct.transmittal_date, ct.uploaded_at FROM customer_transmittal_items cti JOIN customer_transmittals ct ON ct.id = cti.transmittal_id WHERE ct.project_id = ANY($1::int[]) AND ct.analysis_status = 'ANALYSED'",
      [projectIds]
    );
  } catch (error) {
    // transmittal tables not installed yet: the register still works from the imported history
    console.warn('LATEST TRANSMITTALS: transmittal tables unavailable -', error.message);
  }

  return mergeLatest(documents, revisions.rows, items.rows);
}

// alphabetical, numbers inside the text compared as numbers (A-2 before A-10)
function sortDocuments(documents) {
  return documents.slice().sort((a, b) => naturalCompare(a.document_number, b.document_number) || Number(a.id) - Number(b.id));
}

module.exports = { attachLatestTransmittals, sortDocuments, mergeLatest, latestFields, latestFromRevisions, pickLatestItem, ymd, naturalCompare };
