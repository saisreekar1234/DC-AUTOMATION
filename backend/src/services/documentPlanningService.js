// Planning data (responsible person, start date, due date, reminder) for documents.
// Kept in its own service so the existing document code is not touched.
// NOTE: no backtick strings on purpose.

const pool = require("../config/database");

const SELECT_COLUMNS =
  "d.id AS document_id, d.project_id, d.responsible_person, " +
  "to_char(d.start_date, 'YYYY-MM-DD') AS start_date, " +
  "to_char(d.due_date, 'YYYY-MM-DD') AS due_date, " +
  "d.reminder_days";

const LIST_SQL =
  "SELECT " + SELECT_COLUMNS + " FROM documents d " +
  "WHERE ($1::int IS NULL OR d.project_id = $1) ORDER BY d.id";

const ONE_SQL = "SELECT " + SELECT_COLUMNS + " FROM documents d WHERE d.id = $1";

// 42703 = column does not exist (migration 011 not run yet)
function isMissingColumn(error) {
  return error && error.code === "42703";
}

async function listPlanning(projectId) {
  try {
    const result = await pool.query(LIST_SQL, [projectId ? Number(projectId) : null]);
    return { available: true, items: result.rows };
  } catch (error) {
    if (isMissingColumn(error)) return { available: false, items: [] };
    throw error;
  }
}

async function getPlanning(documentId) {
  const result = await pool.query(ONE_SQL, [Number(documentId)]);
  return result.rows[0] || null;
}

const EDITABLE = ["responsible_person", "start_date", "due_date", "reminder_days"];

async function updatePlanning(documentId, changes) {
  const sets = [];
  const values = [];

  EDITABLE.forEach(function (key) {
    if (changes[key] !== undefined) {
      values.push(changes[key]);
      sets.push(key + " = $" + values.length);
    }
  });

  if (!sets.length) return getPlanning(documentId);

  values.push(Number(documentId));

  const sql =
    "UPDATE documents d SET " + sets.join(", ") + ", updated_at = NOW() " +
    "WHERE d.id = $" + values.length + " RETURNING d.id";

  const updated = await pool.query(sql, values);
  if (!updated.rows.length) return null;

  return getPlanning(documentId);
}

module.exports = { listPlanning, getPlanning, updatePlanning };
