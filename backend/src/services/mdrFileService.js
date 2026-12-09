// Stores the uploaded MDR workbook next to its register batch and gives it back on request.
//
// Files live in  backend/uploads/mdr-files/<projectId>/<batchId>_<original name>
// The database keeps the relative path (so the folder can be moved between machines).

const fs = require("fs");
const path = require("path");
const pool = require("../config/database");

const BACKEND_ROOT = path.resolve(__dirname, "../..");
const FILES_ROOT = path.resolve(process.env.MDR_FILES_ROOT || path.join(BACKEND_ROOT, "uploads/mdr-files"));

const MIME_BY_EXT = {
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
  ".xls": "application/vnd.ms-excel",
};

function safeName(name) {
  const base = path.basename(String(name || "mdr.xlsx"));
  const cleaned = base.replace(/[^A-Za-z0-9._ ()-]+/g, "_").replace(/^\.+/, "");
  return cleaned.slice(-120) || "mdr.xlsx";
}

function isAdminUser(user) {
  return String((user && user.role) || "").toLowerCase() === "admin";
}

// Never throws: a problem while saving the copy must not undo a finished import.
async function saveSourceFile(batchId, projectId, file) {
  try {
    if (!batchId || !file || !file.buffer) return null;

    const folder = path.join(FILES_ROOT, String(Number(projectId)));
    fs.mkdirSync(folder, { recursive: true });

    const stored = batchId + "_" + safeName(file.originalname);
    fs.writeFileSync(path.join(folder, stored), file.buffer);

    const relative = path.relative(BACKEND_ROOT, path.join(folder, stored)).split(path.sep).join("/");
    const mime = MIME_BY_EXT[path.extname(stored).toLowerCase()] || file.mimetype || "application/octet-stream";

    await pool.query(
      "UPDATE document_register_batches SET source_file_path = $1, source_file_size = $2, source_file_mime = $3 WHERE id = $4",
      [relative, file.buffer.length, mime, batchId]
    );
    return relative;
  } catch (error) {
    console.warn("MDR FILE NOT SAVED (import itself succeeded):", error.message);
    return null;
  }
}

// uploaded MDR files the user may see (admin: all projects, others: their projects)
async function listFiles(user, projectId) {
  const result = await pool.query(
    "SELECT b.id, b.project_id, p.project_code, p.project_name, b.batch_name, b.source_filename, " +
      "b.worksheet_name, b.status, b.total_rows, b.created_at, b.activated_at, u.name AS uploaded_by, " +
      "(b.source_file_path IS NOT NULL) AS has_file, b.source_file_size " +
      "FROM document_register_batches b " +
      "JOIN projects p ON p.id = b.project_id " +
      "LEFT JOIN users u ON u.id = b.created_by " +
      "WHERE b.status IN ('active', 'superseded', 'archived') " +
      "AND ($1::int IS NULL OR b.project_id = $1) " +
      "AND ($2::boolean OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = b.project_id AND pm.user_id = $3)) " +
      "ORDER BY b.created_at DESC LIMIT 200",
    [projectId || null, isAdminUser(user), user.user_id]
  );
  return result.rows;
}

// -> { absolutePath, filename, mime }  or throws an error with statusCode
async function getFileForDownload(user, batchId) {
  const result = await pool.query(
    "SELECT id, project_id, source_filename, source_file_path, source_file_mime FROM document_register_batches WHERE id = $1",
    [batchId]
  );
  const batch = result.rows[0];

  if (!batch) {
    const error = new Error("MDR file not found");
    error.statusCode = 404;
    throw error;
  }

  if (!isAdminUser(user)) {
    const access = await pool.query(
      "SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 LIMIT 1",
      [batch.project_id, user.user_id]
    );
    if (!access.rows.length) {
      const error = new Error("You do not have access to this project");
      error.statusCode = 403;
      throw error;
    }
  }

  if (!batch.source_file_path) {
    const error = new Error("This MDR was imported before file storage was added, so its original file was not kept. Upload it again to make it downloadable.");
    error.statusCode = 404;
    throw error;
  }

  const absolutePath = path.resolve(BACKEND_ROOT, batch.source_file_path);
  // the stored path must stay inside the MDR folder
  if (absolutePath.indexOf(FILES_ROOT + path.sep) !== 0 || !fs.existsSync(absolutePath)) {
    const error = new Error("The stored MDR file is missing on the server");
    error.statusCode = 404;
    throw error;
  }

  return {
    absolutePath,
    filename: safeName(batch.source_filename || path.basename(absolutePath)),
    mime: batch.source_file_mime || "application/octet-stream",
  };
}

module.exports = { saveSourceFile, listFiles, getFileForDownload };
