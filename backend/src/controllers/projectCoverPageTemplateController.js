const projectCoverPageTemplateService = require(
  "../services/projectCoverPageTemplateService"
);
const projectMemberService = require(
  "../services/projectMemberService"
);

function isAdmin(req) {
  return String(req.user?.role || "").toLowerCase() === "admin";
}

async function ensureProjectAccess(req, res, projectId) {
  if (isAdmin(req)) {
    return true;
  }

  const hasAccess = await projectMemberService.hasProjectAccess(
    projectId,
    req.user.user_id
  );

  if (!hasAccess) {
    res.status(403).json({
      message: "You do not have access to this project",
    });
    return false;
  }

  return true;
}

async function getTemplate(req, res) {
  try {
    const projectId = Number(req.params.projectId);

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({
        message: "A valid project id is required",
      });
    }

    if (!(await ensureProjectAccess(req, res, projectId))) {
      return;
    }

    const template = await projectCoverPageTemplateService.getTemplate(
      projectId
    );

    if (!template) {
      return res.status(404).json({
        message: "No cover page template configured for this project",
      });
    }

    return res.json({ template });
  } catch (error) {
    console.error("GET COVER PAGE TEMPLATE ERROR:", error);
    return res.status(error.statusCode || 500).json({
      message: error.message || "Failed to fetch cover-page template",
    });
  }
}

async function uploadTemplate(req, res) {
  try {
    const projectId = Number(req.params.projectId);

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({
        message: "A valid project id is required",
      });
    }

    if (!isAdmin(req)) {
      return res.status(403).json({
        message: "Only administrators can upload or replace project cover-page templates",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        message: "Please upload a PDF cover-page template",
      });
    }

    const template = await projectCoverPageTemplateService.saveTemplate(
      projectId,
      req.file
    );

    // Read the new template and draft its field layout automatically.
    // Failure here never fails the upload: the admin can still configure by hand.
    let analysis = null;
    try {
      const fs = require("fs");
      const { analyzeInWorker } = require("../services/coverPageAnalyzeRunner");
      const projectCoverPageConfigService = require("../services/projectCoverPageConfigService");

      const result = await analyzeInWorker(fs.readFileSync(template.template_file_path));
      // labels the rules could not place are offered to Claude when ANTHROPIC_API_KEY is set
      result.report.ai = await require("../services/coverPageAiAssist").assistAnalysis(result, null);
      const found = result.config.field_mappings.length || result.config.table_mappings.length;

      if (found) {
        await projectCoverPageConfigService.saveConfig(projectId, result.config, req.user.user_id);
      }

      analysis = { saved: !!found, report: result.report };
    } catch (analysisError) {
      console.warn("COVER PAGE AUTO-ANALYSIS FAILED:", analysisError.message);
    }

    return res.status(201).json({
      message: "Cover-page template uploaded successfully",
      template,
      analysis,
    });
  } catch (error) {
    console.error("UPLOAD COVER PAGE TEMPLATE ERROR:", error);
    return res.status(error.statusCode || 500).json({
      message: error.message || "Failed to upload cover-page template",
    });
  }
}

module.exports = {
  getTemplate,
  uploadTemplate,
};
