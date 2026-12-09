const pool = require("../config/database");
const coverPageService = require("../services/coverPageService");
const projectMemberService = require("../services/projectMemberService");

function isAdmin(req) {
  return String((req.user && req.user.role) || "").toLowerCase() === "admin";
}

async function generateCoverPage(req, res) {
  try {
    const documentId = Number(req.params.id);

    if (!Number.isInteger(documentId) || documentId <= 0) {
      return res.status(400).json({
        message: "A valid document id is required",
      });
    }

    // Same rule as the bulk endpoint: admins, or members of the document's project.
    if (!isAdmin(req)) {
      const doc = await pool.query(
        "SELECT project_id FROM documents WHERE id = $1",
        [documentId]
      );

      if (!doc.rows.length) {
        return res.status(404).json({ message: "Document not found" });
      }

      const access = await projectMemberService.hasProjectAccess(
        doc.rows[0].project_id,
        req.user.user_id
      );

      if (!access) {
        return res.status(403).json({
          message: "You do not have access to this project",
        });
      }
    }

    await coverPageService.generateCoverPage(documentId, res);
  } catch (error) {
    console.error("COVER PAGE GENERATION ERROR:", error);

    if (!res.headersSent) {
      return res.status(error.statusCode || 500).json({
        message: error.message || "Failed to generate cover page",
      });
    }

    res.end();
  }
}

module.exports = {
  generateCoverPage,
};
