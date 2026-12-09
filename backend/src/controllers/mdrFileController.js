const mdrFileService = require("../services/mdrFileService");
const mdrExportService = require("../services/mdrExportService");

// GET /api/mdr-files?project_id=3
async function listMdrFiles(req, res) {
  try {
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;
    if (req.query.project_id && (!Number.isInteger(projectId) || projectId <= 0)) {
      return res.status(400).json({ message: "A valid project_id is required" });
    }

    const files = await mdrFileService.listFiles(req.user, projectId);
    res.json({ files });
  } catch (error) {
    console.error("LIST MDR FILES ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to load MDR files" });
  }
}

// GET /api/mdr-files/:id/download
async function downloadMdrFile(req, res) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "A valid MDR file id is required" });
    }

    const file = await mdrFileService.getFileForDownload(req.user, id);
    res.setHeader("Content-Type", file.mime);
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.download(file.absolutePath, file.filename);
  } catch (error) {
    console.error("DOWNLOAD MDR FILE ERROR:", error);
    if (!res.headersSent) {
      res.status(error.statusCode || 500).json({ message: error.message || "Unable to download the MDR file" });
    }
  }
}

// GET /api/mdr-files/export?project_id=3
// The register of the project as an Excel workbook with the LATEST status of every document
// (current revision, responsible person, latest customer transmittal, response code ...).
async function exportLatestStatus(req, res) {
  try {
    const projectId = Number(req.query.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ message: "project_id is required" });
    }

    const file = await mdrExportService.buildStatusWorkbook(req.user, projectId);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", "attachment; filename=\"" + file.filename + "\"");
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, X-Document-Count");
    res.setHeader("X-Document-Count", String(file.documents));
    res.send(file.buffer);
  } catch (error) {
    console.error("EXPORT MDR STATUS ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to create the Excel file" });
  }
}

module.exports = { listMdrFiles, downloadMdrFile, exportLatestStatus };
