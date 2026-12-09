const XLSX = require('xlsx');
const pool = require('../config/database');
const parser = require('./mdrRevisionParser');
const { dateValue, validRevisionCode, cleanPerson, personKey } = parser;

// Header aliases are suggestions, not hard-coded column positions. The user can
// confirm or override every detected mapping in the preview screen.
const FIELD_ALIASES = {
  document_number: ['document number', 'document no', 'doc no', 'document id', 'internal document number', 'vendor document number', 'vendor doc no', 'supplier document number', 'sulzer doc no', 'sulzer document number'],
  title: ['document title', 'title', 'document description', 'document name', 'sulzer title doc', 'description'],
  customer_document_number: ['customer document number', 'customer doc no', 'client document number', 'client doc no', 'adnoc document no', 'company feed document number'],
  vendor_document_number: ['vendor document number', 'vendor doc no', 'supplier document number', 'sulzer doc no', 'sulzer doc no drg no', 'sulzer document number', 'internal document number'],
  revision_code: ['current revision', 'revision number', 'revision level', 'revision', 'rev', 'current rev'],
  status: ['current status', 'document current status', 'document status', 'status', 'approval status'],
  stage: ['stage', 'review stage', 'submission stage'],
  responsible_person: ['responsible person', 'document responsible person', 'document owner', 'responsible engineer', 'owner'],
  revision_date: ['revision date', 'date of revision', 'issue date', 'revision issue date'],
  first_planned_submission_date: ['first planned submission', 'first submission plan', 'planned date of submission', 'planned submission date', 'first submission date planned'],
  first_actual_submission_date: ['first actual submission', 'first submission date', 'initial submission date', 'submitted date', 'date submitted'],
  due_date: ['due date', 'document due date', 'target submission date', 'contractual due date'],
  customer_returned_date: ['customer returned date', 'actual return date', 'customer return date', 'review return date'],
  transmittal_number: ['transmittal number', 'transmittal no', 'submission reference', 'vendor transmittal no', 'sulzer latest transmittal no', 'sulzer latest trasnmittal no', 'latest transmittal no'],
  customer_transmittal_number: ['customer transmittal number', 'customer transmittal no', 'customer transmittal', 'client transmittal no'],
  approval_code: ['approval code', 'customer approval code', 'response code', 'approval'],
  document_type: ['document type', 'document class', 'class'],
  discipline: ['discipline', 'engineering discipline', 'department'],
  system_unit: ['system unit', 'system unit wellhead', 'system unit well head', 'system', 'unit'],
  tag_number: ['tag number', 'tag no', 'equipment tag', 'tag'],
};

function clean(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}
function norm(value) {
  return clean(value).toLowerCase().replace(/[\r\n]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function makeRows(sheet) {
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true, blankrows: false });
}

// Excel often stores a grouped heading (e.g. "Rev A") in a merged cell over
// several subcolumns. Carry that group label across the merged cells.
function flattenHeader(rows, index, merges = []) {
  const parent = [...(rows[index] || [])];
  const child = rows[index + 1] || [];
  // Fill only genuine merged parent headings, not arbitrary blank cells.
  for (const merge of merges || []) {
    if (merge?.s?.r === index && merge?.e?.r === index) {
      const value = clean(parent[merge.s.c]);
      if (value) for (let col = merge.s.c; col <= merge.e.c; col += 1) parent[col] = value;
    }
  }
  const result = [];
  const max = Math.max(parent.length, child.length);
  for (let i = 0; i < max; i += 1) {
    const p = clean(parent[i]);
    const c = clean(child[i]);
    if (p && c && norm(p) !== norm(c)) result.push(`${p} ${c}`);
    else result.push(c || p);
  }
  return result;
}
function scoreHeader(headers) {
  const normalized = headers.map(norm);
  const has = (field) => FIELD_ALIASES[field].some((alias) => normalized.some((h) => h === norm(alias) || h.includes(norm(alias))));
  let score = 0;
  if (has('document_number') || has('vendor_document_number') || has('customer_document_number')) score += 3;
  if (has('title')) score += 3;
  if (has('revision_code')) score += 2;
  if (normalized.some((h) => h === 'current revision' || h.endsWith(' current revision'))) score += 3;
  if (has('status')) score += 1;
  if (has('responsible_person')) score += 1;
  if (has('first_planned_submission_date')) score += 1;
  return score;
}
function detectHeader(rows, merges = []) {
  let best = { index: -1, headers: [], score: 0, depth: 1 };
  for (let i = 0; i < Math.min(rows.length, 100); i += 1) {
    for (const depth of [1, 2]) {
      const headers = depth === 2 ? flattenHeader(rows, i, merges) : (rows[i] || []).map(clean);
      const score = scoreHeader(headers);
      // Prefer richer two-row headers and the later row when scores tie.
      const populated = headers.filter((header) => clean(header)).length;
      const bestPopulated = best.headers.filter((header) => clean(header)).length;
      if (score > best.score || (score === best.score && score > 0 && (populated > bestPopulated || (populated === bestPopulated && i > best.index)))) {
        best = { index: i, headers, score, depth };
      }
    }
  }
  return best.index >= 0 && best.score >= 5 ? best : null;
}
function detectMapping(headers) {
  const normalized = headers.map(norm);
  const mapping = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    let found = -1;
    let best = 0;
    const firstRevisionBlock = parser.firstGroupColumn(headers);
    for (let i = 0; i < normalized.length; i += 1) {
      const h = normalized[i];
      const isRevisionBlock = parser.revisionToken(headers[i]) !== null;
      const revisionRelatedFields = ['revision_date', 'first_planned_submission_date', 'first_actual_submission_date', 'due_date', 'customer_returned_date', 'transmittal_number', 'customer_transmittal_number', 'approval_code'];
      if (revisionRelatedFields.includes(field) && (isRevisionBlock || (firstRevisionBlock >= 0 && i > firstRevisionBlock))) continue;
      if (field === 'transmittal_number' && /customer|client/.test(h)) continue;
      for (const alias of aliases) {
        const a = norm(alias);
        let score = 0;
        if (h === a) score = 100;
        else if (h && h.includes(a)) score = 50 + a.length;

        if (score > best) { best = score; found = i; }
      }
    }
    mapping[field] = best >= 8 ? found : -1;
  }
  // ADNOC/client document number is the customer number, not the vendor
  // document key. Keep the two fields distinct when the header says ADNOC.
  if (mapping.customer_document_number >= 0 && mapping.customer_document_number === mapping.vendor_document_number) {
    const h = normalized[mapping.customer_document_number] || '';
    if (/adnoc|customer|client|company feed/.test(h)) mapping.vendor_document_number = -1;
    else mapping.customer_document_number = -1;
  }
  return mapping;
}
function cell(row, index) { return Number.isInteger(index) && index >= 0 ? row[index] : ''; }
function canonicalDocumentNumber(row, mapping) {
  // In this product the vendor/internal number is the primary register key.
  return clean(cell(row, mapping.vendor_document_number)) || clean(cell(row, mapping.document_number)) || clean(cell(row, mapping.customer_document_number));
}
function getWorkbookInfo(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const candidates = [];
  for (const name of workbook.SheetNames) {
    const rows = makeRows(workbook.Sheets[name]);
    const detected = detectHeader(rows, workbook.Sheets[name]['!merges'] || []);
    // Keep every worksheet selectable. If automatic detection is uncertain,
    // suggest the densest early row and let the user manually map the fields.
    const fallbackIndex = rows.slice(0, 100).reduce((best, row, index, all) =>
      row.filter((value) => clean(value)).length > (all[best]?.filter((value) => clean(value)).length || 0) ? index : best, 0);
    const header = detected || { index: fallbackIndex, headers: (rows[fallbackIndex] || []).map(clean), score: 0, depth: 1 };
    const mapping = detectMapping(header.headers);
    const sample = rows.slice(header.index + header.depth, header.index + header.depth + 6).map((row) => ({
      document_number: canonicalDocumentNumber(row, mapping),
      title: clean(cell(row, mapping.title)),
      customer_document_number: clean(cell(row, mapping.customer_document_number)),
      responsible_person: clean(cell(row, mapping.responsible_person)),
      planned_date: dateValue(cell(row, mapping.first_planned_submission_date)),
      due_date: dateValue(cell(row, mapping.due_date)),
      revision: validRevisionCode(cell(row, mapping.revision_code)) || clean(cell(row, mapping.revision_code)),
      status: clean(cell(row, mapping.status)),
      responsible_person: clean(cell(row, mapping.responsible_person)),
      planned_date: dateValue(cell(row, mapping.first_planned_submission_date)),
    })).filter((item) => item.document_number || item.title);
    candidates.push({ name, header_row: header.index + 1, header_depth: header.depth, headers: header.headers, mapping, sample, confidence: Math.min(100, Math.round(header.score / 11 * 100)), auto_detected: Boolean(detected), row_count: rows.length, detection_score: header.score });
  }
  candidates.sort((a, b) => b.detection_score - a.detection_score || b.row_count - a.row_count);
  return { sheet_names: workbook.SheetNames, candidates };
}
function parseWorkbook(buffer, options = {}) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const info = getWorkbookInfo(buffer);
  const sheetName = options.sheet_name || info.candidates[0]?.name;
  if (!sheetName || !workbook.Sheets[sheetName]) { const error = new Error('No document-register sheet was detected. Select a worksheet and map its columns.'); error.statusCode = 422; throw error; }
  const rows = makeRows(workbook.Sheets[sheetName]);
  const detected = detectHeader(rows, workbook.Sheets[sheetName]['!merges'] || []);
  const headerRow = Number(options.header_row || detected?.index + 1) - 1;
  const depth = Number(options.header_depth || detected?.depth || 1);
  if (!Number.isInteger(headerRow) || headerRow < 0 || headerRow >= rows.length || ![1, 2].includes(depth)) { const error = new Error('Invalid header row or header depth.'); error.statusCode = 422; throw error; }
  const headers = depth === 2 ? flattenHeader(rows, headerRow, workbook.Sheets[sheetName]['!merges'] || []) : (rows[headerRow] || []).map(clean);
  const mapping = { ...detectMapping(headers), ...(options.mapping || {}) };
  for (const [key, index] of Object.entries(mapping)) {
    if (!Number.isInteger(Number(index)) || Number(index) < -1 || Number(index) >= Math.max(...rows.map((r) => r.length), 0)) { const error = new Error(`Invalid column mapping for ${key}.`); error.statusCode = 422; throw error; }
    mapping[key] = Number(index);
  }
  if (mapping.document_number < 0 && mapping.vendor_document_number < 0 && mapping.customer_document_number < 0) { const error = new Error('Map at least one document-number field before importing.'); error.statusCode = 422; throw error; }
  if (mapping.title < 0) { const error = new Error('Map the document title field before importing.'); error.statusCode = 422; throw error; }
  const parsed = [];
  for (let i = headerRow + depth; i < rows.length; i += 1) {
    const source = rows[i] || [];
    const documentNumber = canonicalDocumentNumber(source, mapping);
    const title = clean(cell(source, mapping.title));
    if (!documentNumber || !title) continue;
    const revisionCode = validRevisionCode(cell(source, mapping.revision_code));
    parsed.push({
      row_number: i + 1,
      document_number: documentNumber,
      title,
      vendor_document_number: clean(cell(source, mapping.vendor_document_number)) || null,
      customer_document_number: clean(cell(source, mapping.customer_document_number)) || null,
      revision_code: revisionCode || null,
      current_status: clean(cell(source, mapping.status)) || null,
      stage: clean(cell(source, mapping.stage)) || null,
      responsible_person: cleanPerson(cell(source, mapping.responsible_person)) || null,
      revision_date: dateValue(cell(source, mapping.revision_date), options.date_order),
      first_planned_submission_date: dateValue(cell(source, mapping.first_planned_submission_date), options.date_order),
      first_actual_submission_date: dateValue(cell(source, mapping.first_actual_submission_date), options.date_order),
      due_date: dateValue(cell(source, mapping.due_date), options.date_order),
      customer_returned_date: dateValue(cell(source, mapping.customer_returned_date), options.date_order),
      transmittal_number: clean(cell(source, mapping.transmittal_number)) || null,
      customer_transmittal_number: clean(cell(source, mapping.customer_transmittal_number)) || null,
      approval_code: clean(cell(source, mapping.approval_code)) || null,
      document_type: clean(cell(source, mapping.document_type)) || null,
      discipline: clean(cell(source, mapping.discipline)) || null,
      system_unit: clean(cell(source, mapping.system_unit)) || null,
      tag_number: clean(cell(source, mapping.tag_number)) || null,
      revision_history: [],
    });
  }
  // Revision blocks ("Rev. A ..." / "Submission Date Rev A" ...): history, repaired cells, real current revision.
  const groups = parser.buildRevisionGroups(headers);
  parser.applyRevisionBlocks(parsed, rows, groups, options);

  // Every other column (Contract No., PO No., SDR Code, Plant, Remarks ...) is kept with the document so
  // a cover page of ANY project can print it:  documents.legacy_metadata.extra = { slug: value }
  const usedColumns = new Set(Object.values(mapping).filter((v) => v >= 0));
  for (const g of groups) for (const list of Object.values(g.columns)) for (const c of list) usedColumns.add(c.index);
  const extraColumns = [];
  headers.forEach((h, index) => {
    const slug = parser.slugify(h);
    if (!slug || usedColumns.has(index) || /^(sheet|no|sr_no|s_no)$/.test(slug)) return;
    if (extraColumns.some((c) => c.slug === slug)) return;
    extraColumns.push({ index, slug });
  });
  for (const item of parsed) {
    const source = rows[item.row_number - 1] || [];
    const extra = {};
    for (const col of extraColumns.slice(0, 80)) {
      const v = source[col.index];
      if (v === undefined || v === null || clean(v) === '') continue;
      const asDate = v instanceof Date ? dateValue(v, options.date_order) : null;
      extra[col.slug] = asDate || clean(v).slice(0, 300);
    }
    item.extra = extra;
  }
  return { sheet_name: sheetName, header_row: headerRow + 1, header_depth: depth, headers, mapping, revision_blocks: groups.map((g) => ({ revision: g.code, columns: Object.fromEntries(Object.entries(g.columns).map(([k, v]) => [k, v.map((c) => c.index)])) })), rows: parsed };
}
function stageFor(status) {
  const text = clean(status).toUpperCase();
  return /APPROVED|ISSUED FOR USE|FINAL|ACCEPTED/.test(text) ? 'APPROVED' : 'REVIEW';
}
async function importRows(projectId, rows, userId, importOptions = {}) {
  const client = await pool.connect();
  const result = { created_documents: 0, updated_documents: 0, created_revisions: 0, updated_revisions: 0, unchanged_revisions: 0, skipped_rows: 0, responsibility_assignments_created: 0, responsibility_names_unmatched: [], responsibility_changes_pending: [], errors: [] };
  try {
    await client.query('BEGIN');
    const batchInsert = await client.query(`INSERT INTO document_register_batches (project_id, batch_name, source_filename, worksheet_name, status, total_rows, created_by) VALUES ($1,$2,$3,$4,'importing',$5,$6) RETURNING id`, [projectId, importOptions.batch_name || 'Document register import', importOptions.source_filename || null, importOptions.sheet_name || null, rows.length, userId || null]);
    const batchId = batchInsert.rows[0].id;
    result.register_batch_id = batchId;
    const memberRows = await client.query(`SELECT u.id, u.name, u.email FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = $1 AND u.is_active = TRUE`, [projectId]);
    const memberMap = new Map();
    for (const member of memberRows.rows) {
      for (const value of [member.name, member.email]) {
        const key = personKey(value);
        if (key) memberMap.set(key, [...(memberMap.get(key) || []), member]);
      }
    }
    const unmatched = new Set();
    for (const row of rows) {
      await client.query('SAVEPOINT import_document_row');
      let rowUnchangedRevisions = 0;
      try {
        const found = await client.query(`SELECT id, current_revision_id FROM documents WHERE project_id = $1 AND register_batch_id = $2 AND document_number = $3 FOR UPDATE`, [projectId, batchId, row.document_number]);
        let document;
        if (!found.rowCount) {
          const inserted = await client.query(`INSERT INTO documents (project_id, register_batch_id, document_number, title, vendor_document_number, customer_document_number, document_type, responsible_person, engineering_discipline, system_unit, first_planned_submission_date, first_actual_submission_date, contractual_due_date, legacy_metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING *`, [projectId, batchId, row.document_number, row.title, row.vendor_document_number, row.customer_document_number, row.document_type, row.responsible_person, row.discipline, row.system_unit, row.first_planned_submission_date, row.first_actual_submission_date, row.due_date, JSON.stringify({ tag_number: row.tag_number, extra: row.extra || {} })]);
          document = inserted.rows[0]; result.created_documents += 1;
        } else {
          const updated = await client.query(`UPDATE documents SET title = $1, vendor_document_number = COALESCE($2, vendor_document_number), customer_document_number = COALESCE($3, customer_document_number), document_type = COALESCE($4, document_type), responsible_person = COALESCE($5, responsible_person), engineering_discipline = COALESCE($6, engineering_discipline), system_unit = COALESCE($7, system_unit), first_planned_submission_date = COALESCE($8, first_planned_submission_date), first_actual_submission_date = COALESCE($9, first_actual_submission_date), contractual_due_date = COALESCE($10, contractual_due_date), legacy_metadata = COALESCE(legacy_metadata, '{}'::jsonb) || $11::jsonb, updated_at = NOW() WHERE id = $12 RETURNING *`, [row.title, row.vendor_document_number, row.customer_document_number, row.document_type, row.responsible_person, row.discipline, row.system_unit, row.first_planned_submission_date, row.first_actual_submission_date, row.due_date, JSON.stringify({ tag_number: row.tag_number, extra: row.extra || {} }), found.rows[0].id]);
          document = updated.rows[0]; result.updated_documents += 1;
        }

        // Import creates an assignment only when none exists. A different imported
        // owner is reported for explicit review; it never silently restarts Day 1.
        if (row.responsible_person) {
          const matches = memberMap.get(personKey(row.responsible_person)) || [];
          const member = matches.length === 1 ? matches[0] : null;
          if (!member) unmatched.add(row.responsible_person);
          else {
            const active = await client.query(`SELECT responsible_user_id FROM document_responsibility_assignments WHERE document_id = $1 AND is_active = TRUE FOR UPDATE`, [document.id]);
            if (!active.rowCount) {
              await client.query(`INSERT INTO project_responsibles (project_id, user_id, is_active, updated_by_user_id) VALUES ($1,$2,TRUE,$3) ON CONFLICT (project_id,user_id) DO UPDATE SET is_active = TRUE, deactivated_at = NULL, updated_by_user_id = EXCLUDED.updated_by_user_id`, [projectId, member.id, userId || null]);
              await client.query(`INSERT INTO document_responsibility_assignments (document_id, responsible_user_id, assigned_by_user_id, assigned_at) VALUES ($1,$2,$3,NOW())`, [document.id, member.id, userId || null]);
              await client.query(`UPDATE documents SET responsible_person = $2 WHERE id = $1`, [document.id, member.name]);
              result.responsibility_assignments_created += 1;
            } else if (String(active.rows[0].responsible_user_id) !== String(member.id)) {
              result.responsibility_changes_pending.push({ document_number: row.document_number, imported_name: row.responsible_person, matched_user_id: member.id });
            }
          }
        }

        // Import historical revisions first, then explicitly set the current revision.
        const revisionMap = new Map();
        const history = [...(row.revision_history || [])].sort((a, b) => String(a.submitted_date || a.revision_date || '').localeCompare(String(b.submitted_date || b.revision_date || '')));
        for (const historical of history) {
          const code = validRevisionCode(historical.revision_code);
          if (!code) continue;
          const existing = await client.query(`SELECT id FROM revisions WHERE document_id = $1 AND UPPER(revision_code) = UPPER($2) LIMIT 1`, [document.id, code]);
          if (existing.rowCount) {
            const existingId = existing.rows[0].id;
            await client.query(`UPDATE revisions SET revision_date = COALESCE($1, revision_date), submitted_date = COALESCE($2, submitted_date), customer_returned_date = COALESCE($3, customer_returned_date), transmittal_number = COALESCE($4, transmittal_number), customer_transmittal_number = COALESCE($5, customer_transmittal_number), approval_code = COALESCE($6, approval_code) WHERE id = $7`, [historical.revision_date || historical.submitted_date, historical.submitted_date, historical.customer_returned_date, historical.transmittal_number, historical.customer_transmittal_number, historical.approval_code, existingId]);
            revisionMap.set(code, existingId); rowUnchangedRevisions += 1; result.updated_revisions += 1; continue;
          }
          const seq = await client.query(`SELECT COALESCE(MAX(sequence_order),0) + 1 AS next_order FROM revisions WHERE document_id = $1`, [document.id]);
          const inserted = await client.query(`INSERT INTO revisions (document_id, revision_code, sequence_order, revision_stage, stage, issue_purpose, status, revision_date, submitted_date, customer_returned_date, transmittal_number, customer_transmittal_number, approval_code, created_by) VALUES ($1,$2,$3,'REVIEW','REVIEW','Imported from VDRL','Imported',$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [document.id, code, Number(seq.rows[0].next_order), historical.revision_date, historical.submitted_date, historical.customer_returned_date, historical.transmittal_number, historical.customer_transmittal_number, historical.approval_code, userId || null]);
          revisionMap.set(code, inserted.rows[0].id); result.created_revisions += 1;
        }
        const currentCode = validRevisionCode(row.revision_code);
        if (currentCode) {
          let current = await client.query(`SELECT id FROM revisions WHERE document_id = $1 AND UPPER(revision_code) = UPPER($2) LIMIT 1`, [document.id, currentCode]);
          let currentId;
          if (current.rowCount) {
            currentId = current.rows[0].id;
            await client.query(`UPDATE revisions SET revision_date = COALESCE($1, revision_date), submitted_date = COALESCE($2, submitted_date), customer_returned_date = COALESCE($3, customer_returned_date), transmittal_number = COALESCE($4, transmittal_number), customer_transmittal_number = COALESCE($5, customer_transmittal_number), approval_code = COALESCE($6, approval_code), status = COALESCE($7, status), revision_stage = COALESCE($8, revision_stage), stage = COALESCE($8, stage) WHERE id = $9`, [row.revision_date, (row.current_entry && row.current_entry.submitted_date) || null, row.customer_returned_date, row.transmittal_number, row.customer_transmittal_number, row.approval_code, row.current_status, stageFor(row.current_status), currentId]);
            result.updated_revisions += 1; rowUnchangedRevisions += 1;
          } else {
            const seq = await client.query(`SELECT COALESCE(MAX(sequence_order),0) + 1 AS next_order FROM revisions WHERE document_id = $1`, [document.id]);
            const inserted = await client.query(`INSERT INTO revisions (document_id, revision_code, sequence_order, revision_stage, stage, issue_purpose, status, reason_for_issue, revision_date, submitted_date, customer_returned_date, transmittal_number, customer_transmittal_number, approval_code, created_by) VALUES ($1,$2,$3,$4,$4,'Imported from VDRL',$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [document.id, currentCode, Number(seq.rows[0].next_order), stageFor(row.current_status), row.current_status || 'Imported', null, row.revision_date || (row.current_entry && row.current_entry.submitted_date) || null, (row.current_entry && row.current_entry.submitted_date) || null, row.customer_returned_date, row.transmittal_number, row.customer_transmittal_number, row.approval_code, userId || null]);
            currentId = inserted.rows[0].id; result.created_revisions += 1;
          }
          await client.query(`UPDATE documents SET current_revision_id = $1, updated_at = NOW() WHERE id = $2`, [currentId, document.id]);
        } else if (!document.current_revision_id) {
          const latest = await client.query(`SELECT id FROM revisions WHERE document_id = $1 ORDER BY sequence_order DESC NULLS LAST, id DESC LIMIT 1`, [document.id]);
          if (latest.rowCount) await client.query(`UPDATE documents SET current_revision_id = $1 WHERE id = $2`, [latest.rows[0].id, document.id]);
        }
        result.unchanged_revisions += rowUnchangedRevisions;
        await client.query('RELEASE SAVEPOINT import_document_row');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT import_document_row');
        await client.query('RELEASE SAVEPOINT import_document_row');
        result.skipped_rows += 1;
        result.errors.push({ row_number: row.row_number, document_number: row.document_number, message: error.message });
      }
    }
    result.responsibility_names_unmatched = [...unmatched];
    // A replacement is atomic: any skipped row prevents activation and rolls back the whole batch.
    if (result.skipped_rows > 0) {
      const error = new Error(`Register replacement cancelled: ${result.skipped_rows} row(s) failed validation. The previous register remains active.`);
      error.statusCode = 422;
      error.details = result.errors;
      throw error;
    }
    await client.query(`UPDATE document_register_batches SET status = 'superseded', superseded_at = NOW() WHERE project_id = $1 AND status = 'active'`, [projectId]);
    await client.query(`UPDATE document_register_batches SET status = 'active', activated_at = NOW() WHERE id = $1`, [batchId]);
    await client.query(`UPDATE projects SET active_register_batch_id = $1, updated_at = NOW() WHERE id = $2`, [batchId, projectId]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
async function previewExcel(buffer, options = {}) {
  const info = getWorkbookInfo(buffer);
  if (!options.sheet_name) return info;
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheet = workbook.Sheets[options.sheet_name];
  if (!sheet) { const error = new Error('Selected worksheet was not found.'); error.statusCode = 422; throw error; }
  const rows = makeRows(sheet);
  const rowIndex = Math.max(0, Number(options.header_row || 1) - 1);
  const depth = [1, 2].includes(Number(options.header_depth)) ? Number(options.header_depth) : 1;
  const headers = depth === 2 ? flattenHeader(rows, rowIndex, sheet['!merges'] || []) : (rows[rowIndex] || []).map(clean);
  const mapping = detectMapping(headers);
  const sample = rows.slice(rowIndex + depth, rowIndex + depth + 6).map((row) => ({
    document_number: canonicalDocumentNumber(row, mapping), title: clean(cell(row, mapping.title)),
    customer_document_number: clean(cell(row, mapping.customer_document_number)),
    responsible_person: clean(cell(row, mapping.responsible_person)),
    planned_date: dateValue(cell(row, mapping.first_planned_submission_date), options.date_order),
    due_date: dateValue(cell(row, mapping.due_date), options.date_order),
    revision: validRevisionCode(cell(row, mapping.revision_code)) || clean(cell(row, mapping.revision_code)),
    status: clean(cell(row, mapping.status)), responsible_person: clean(cell(row, mapping.responsible_person)),
    planned_date: dateValue(cell(row, mapping.first_planned_submission_date)),
  })).filter((item) => item.document_number || item.title);
  const candidate = { name: options.sheet_name, header_row: rowIndex + 1, header_depth: depth, headers, mapping, sample, confidence: Math.min(100, Math.round(scoreHeader(headers) / 11 * 100)), auto_detected: Boolean(detectHeader(rows, sheet['!merges'] || [])), row_count: rows.length };
  return { ...info, candidates: [candidate, ...info.candidates.filter((item) => item.name !== options.sheet_name)] };
}
async function importExcel(buffer, projectId, userId, options = {}) {
  if (!buffer) throw new Error('Excel file is required.');
  const parsed = parseWorkbook(buffer, options);
  if (!parsed.rows.length) { const error = new Error('No document rows were found using the selected worksheet and field mapping.'); error.statusCode = 422; throw error; }
  const imported = await importRows(projectId, parsed.rows, userId, { source_filename: options.source_filename, sheet_name: parsed.sheet_name, batch_name: options.batch_name });
  return { sheet_name: parsed.sheet_name, header_row: parsed.header_row, header_depth: parsed.header_depth, total_rows: parsed.rows.length, mapping: parsed.mapping, ...imported };
}
module.exports = { previewExcel, parseWorkbook, importExcel, FIELD_ALIASES, detectHeader, detectMapping, parser };
