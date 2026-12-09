'use strict';

// "Download the MDR with the latest status": one workbook per project with
//   Register              one row per document, alphabetical, with current revision, status,
//                         responsible person, latest Sulzer submission and latest CUSTOMER
//                         transmittal (number, date, revision, response code)
//   Revision History      every revision of every document with its transmittals and codes
//   Customer Transmittals every uploaded customer transmittal line with its match / response status

const pool = require('../config/database');
const documentService = require('./documentService');
const planningService = require('./documentPlanningService');
const { buildXlsx } = require('./xlsxWriter');
const { ymd } = require('./documentTransmittalService');

const DAY_MS = 86400000;

function isAdminUser(user) {
  return String((user && user.role) || '').toLowerCase() === 'admin';
}

function show(date) {
  const v = ymd(date);
  if (!v) return '';
  const [y, m, d] = v.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return d + '-' + months[Number(m) - 1] + '-' + y;
}

function words(value) {
  return String(value || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function dueStatus(document, today) {
  if (!document.due_date) return '';
  const due = Date.UTC(...ymd(document.due_date).split('-').map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))));
  const done = /APPROV|ISSUED|CLOSED|COMPLETE|CANCEL/i.test(String(document.current_revision_status || ''));
  if (done) return 'Completed';
  const days = Math.floor((due - today) / DAY_MS);
  if (days < 0) return 'Overdue ' + Math.abs(days) + 'd';
  if (days <= (Number.isFinite(Number(document.reminder_days)) ? Number(document.reminder_days) : 7)) return days === 0 ? 'Due today' : 'Due in ' + days + 'd';
  return 'On track';
}

// pure: rows -> sheets (unit-tested)
function buildSheets(documents, revisions, items, planning, today) {
  const plan = new Map((planning || []).map((p) => [p.document_id, p]));
  const sources = { UPLOADED_TRANSMITTAL: 'Uploaded transmittal', REGISTER: 'MDR history' };
  const base = today || Date.now();

  const register = {
    name: 'Register',
    columns: [
      { header: 'No.', width: 6 }, { header: 'Document Number', width: 30 }, { header: 'Customer Document No.', width: 34 },
      { header: 'Vendor Document No.', width: 24 }, { header: 'Title', width: 55 }, { header: 'Project', width: 12 },
      { header: 'Current Revision', width: 10 }, { header: 'Stage', width: 12 }, { header: 'Status', width: 22 },
      { header: 'Responsible Person', width: 22 }, { header: 'Latest Sulzer Transmittal', width: 22 }, { header: 'Submission Date', width: 14 },
      { header: 'Submitted Rev.', width: 10 }, { header: 'Latest Customer Transmittal', width: 26 }, { header: 'Customer Transmittal Date', width: 14 },
      { header: 'Customer Rev.', width: 10 }, { header: 'Customer Response / Code', width: 40 }, { header: 'Response Type', width: 16 },
      { header: 'Response Processed', width: 12 }, { header: 'Transmittal Source', width: 18 }, { header: 'Start Date', width: 13 },
      { header: 'Due Date', width: 13 }, { header: 'Due Status', width: 13 }, { header: 'Revisions', width: 9 }, { header: 'Last Updated', width: 14 },
    ],
    rows: documents.map((d, i) => {
      const p = plan.get(d.id) || {};
      const merged = Object.assign({}, d, { due_date: p.due_date || d.due_date, reminder_days: p.reminder_days != null ? p.reminder_days : d.reminder_days });
      return [
        i + 1, d.document_number || '', d.customer_document_number || '', d.vendor_document_number || '', d.title || '', d.project_code || d.project_id || '',
        d.current_revision_code || '', words(d.current_revision_stage || d.revision_stage), words(d.current_revision_status || d.revision_status || d.status),
        p.responsible_person || d.active_responsible_person || d.responsible_person || '',
        d.latest_sulzer_transmittal_number || '', show(d.latest_sulzer_submission_date), d.latest_sulzer_submission_revision || '',
        d.latest_customer_transmittal_reference || '', show(d.latest_customer_transmittal_date), d.latest_customer_revision || '',
        d.latest_customer_response_code || '', words(d.latest_customer_response_type),
        d.latest_customer_response_processed === true ? 'Yes' : d.latest_customer_response_processed === false ? 'No' : '',
        sources[d.latest_customer_transmittal_source] || '', show(p.start_date || d.start_date), show(merged.due_date), dueStatus(merged, base),
        Number(d.revision_history_count) || 0, show(d.updated_at),
      ];
    }),
  };

  const byDoc = new Map(documents.map((d) => [d.id, d]));
  const history = {
    name: 'Revision History',
    columns: [
      { header: 'Document Number', width: 30 }, { header: 'Title', width: 45 }, { header: 'Revision', width: 9 }, { header: 'Stage', width: 12 },
      { header: 'Status', width: 18 }, { header: 'Submission Date', width: 14 }, { header: 'Sulzer Transmittal', width: 22 },
      { header: 'Customer Return Date', width: 14 }, { header: 'Customer Transmittal', width: 24 }, { header: 'Approval Code', width: 40 }, { header: 'Issue Purpose', width: 34 },
    ],
    rows: revisions
      .filter((r) => byDoc.has(r.document_id))
      .sort((a, b) => String(byDoc.get(a.document_id).document_number).localeCompare(String(byDoc.get(b.document_id).document_number), undefined, { numeric: true }) || (Number(a.sequence_order) || 0) - (Number(b.sequence_order) || 0))
      .map((r) => {
        const d = byDoc.get(r.document_id);
        return [d.document_number || '', d.title || '', r.revision_code || '', words(r.revision_stage || r.stage), words(r.status), show(r.submitted_date), r.transmittal_number || '', show(r.customer_returned_date), r.customer_transmittal_number || '', r.approval_code || '', r.issue_purpose || ''];
      }),
  };

  const transmittals = {
    name: 'Customer Transmittals',
    columns: [
      { header: 'Transmittal', width: 22 }, { header: 'Date', width: 13 }, { header: 'Customer Document No.', width: 34 }, { header: 'Document Number', width: 28 },
      { header: 'Customer Rev.', width: 10 }, { header: 'Code / Purpose', width: 30 }, { header: 'Response Type', width: 16 }, { header: 'Processed', width: 10 }, { header: 'Match', width: 18 },
    ],
    rows: items
      .slice()
      .sort((a, b) => (ymd(b.transmittal_date) || '').localeCompare(ymd(a.transmittal_date) || '') || String(a.customer_document_number).localeCompare(String(b.customer_document_number), undefined, { numeric: true }))
      .map((it) => {
        const d = byDoc.get(it.document_id);
        return [it.transmittal_reference || '', show(it.transmittal_date), it.customer_document_number || '', d ? d.document_number : '', it.customer_revision || '', it.purpose_code || '', words(it.response_type), it.response_processed ? 'Yes' : 'No', words(it.document_match_status)];
      }),
  };

  return [register, history, transmittals];
}

async function ensureAccess(user, projectId) {
  if (isAdminUser(user)) return;
  const access = await pool.query('SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 LIMIT 1', [projectId, user.user_id]);
  if (!access.rows.length) {
    const error = new Error('You do not have access to this project');
    error.statusCode = 403;
    throw error;
  }
}

async function buildStatusWorkbook(user, projectId) {
  await ensureAccess(user, projectId);

  const documents = await documentService.getDocuments(projectId);
  const ids = documents.map((d) => d.id);

  const revisions = ids.length
    ? (await pool.query('SELECT id, document_id, revision_code, sequence_order, revision_stage, status, issue_purpose, submitted_date, customer_returned_date, transmittal_number, customer_transmittal_number, approval_code FROM revisions WHERE document_id = ANY($1::int[])', [ids])).rows
    : [];

  let items = [];
  try {
    items = (await pool.query(
      "SELECT cti.id, cti.document_id, cti.customer_document_number, cti.customer_revision, cti.purpose_code, cti.response_type, cti.response_processed, cti.document_match_status, ct.transmittal_reference, ct.transmittal_date FROM customer_transmittal_items cti JOIN customer_transmittals ct ON ct.id = cti.transmittal_id WHERE ct.project_id = $1 AND ct.analysis_status = 'ANALYSED'",
      [projectId]
    )).rows;
  } catch (error) {
    console.warn('MDR EXPORT: transmittal tables unavailable -', error.message);
  }

  const planning = (await planningService.listPlanning(projectId)).items;
  const project = (await pool.query('SELECT project_code FROM projects WHERE id = $1', [projectId])).rows[0];

  const t = new Date();
  const today = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  return {
    buffer: buildXlsx(buildSheets(documents, revisions, items, planning, today)),
    filename: 'MDR_' + String((project && project.project_code) || projectId).replace(/[^A-Za-z0-9._-]+/g, '_') + '_latest_status_' + ymd(t) + '.xlsx',
    documents: documents.length,
  };
}

module.exports = { buildStatusWorkbook, buildSheets };
