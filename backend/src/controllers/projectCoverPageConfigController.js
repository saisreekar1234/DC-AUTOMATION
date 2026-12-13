// NOTE: no backtick (template literal) strings in this file on purpose.

const pool = require("../config/database");
const projectCoverPageConfigService = require("../services/projectCoverPageConfigService");
const projectMemberService = require("../services/projectMemberService");
const coverPageService = require("../services/coverPageService");

function isAdmin(req) {
  return String((req.user && req.user.role) || "").toLowerCase() === "admin";
}

async function ensureProjectAccess(req, res, projectId) {
  if (isAdmin(req)) return true;
  const access = await projectMemberService.hasProjectAccess(projectId, req.user.user_id);
  if (!access) {
    res.status(403).json({ message: "You do not have access to this project" });
    return false;
  }
  return true;
}

// The folder-based config (templates/cover-pages/<code>/config.json) wins over the
// database, so the Designer must show it and must not pretend to save over it.
async function getFileConfigForProject(projectId) {
  const result = await pool.query("SELECT project_code FROM projects WHERE id = $1", [projectId]);
  if (!result.rows.length) return null;

  const projectCode = result.rows[0].project_code;
  const fileConfig = coverPageService.loadFileConfig(projectCode);
  return fileConfig ? { projectCode: projectCode, fileConfig: fileConfig } : null;
}

async function getConfig(req, res) {
  try {
    if (!(await ensureProjectAccess(req, res, req.params.projectId))) return;

    const dbConfig = await projectCoverPageConfigService.getActiveConfig(req.params.projectId);
    const file = await getFileConfigForProject(req.params.projectId);

    if (file) {
      return res.json({
        template: dbConfig ? dbConfig.template : null,
        layout_config: file.fileConfig.layout_config,
        field_mappings: file.fileConfig.field_mappings,
        table_mappings: file.fileConfig.table_mappings,
        logo_config: file.fileConfig.logo_config,
        config_source: "file",
        config_file: "templates/cover-pages/" + file.projectCode + "/config.json",
      });
    }

    if (!dbConfig) {
      return res.status(404).json({ message: "No cover-page template configured for this project" });
    }

    res.json(Object.assign({}, dbConfig, { config_source: "database" }));
  } catch (error) {
    console.error("GET COVER PAGE CONFIG ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to load cover-page configuration" });
  }
}

async function updateConfig(req, res) {
  try {
    if (!isAdmin(req)) {
      return res.status(403).json({ message: "Only administrators can configure cover-page fields" });
    }

    const file = await getFileConfigForProject(req.params.projectId);
    if (file) {
      return res.status(409).json({
        message:
          "This project's layout is managed by templates/cover-pages/" + file.projectCode +
          "/config.json on the server. Edit that file and deploy it; saving here would have no effect.",
      });
    }

    const config = await projectCoverPageConfigService.saveConfig(
      req.params.projectId,
      req.body || {},
      req.user.user_id
    );
    res.json(Object.assign({}, config, { config_source: "database" }));
  } catch (error) {
    console.error("UPDATE COVER PAGE CONFIG ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to save cover-page configuration" });
  }
}

// POST /api/project-cover-page-configs/:projectId/analyze
// body: { document_id?: number, save?: boolean, total_pages_extra?: number, constants?: object, default_purpose?: string }
//   Reads the project's uploaded template PDF and drafts the field/table layout.
//   document_id : a real document whose values are printed in the template (its title,
//                 number ... are then recognised and mapped too)
//   save        : store the draft as the project's layout (otherwise preview only)
async function analyzeConfig(req, res) {
  try {
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ message: "A valid project id is required" });
    }
    if (!isAdmin(req)) {
      return res.status(403).json({ message: "Only administrators can analyse cover-page templates" });
    }

    const body = req.body || {};
    const active = await projectCoverPageConfigService.getActiveConfig(projectId);
    if (!active || !active.template) {
      return res.status(409).json({ message: "Upload a cover-page template for this project first" });
    }

    const fs = require("fs");
    const { analyzeInWorker } = require("../services/coverPageAnalyzeRunner");

    const project = await pool.query(
      "SELECT project_code FROM projects WHERE id = $1",
      [projectId]
    );
    const projectCode = project.rows[0] && project.rows[0].project_code;
    const templatePath = coverPageService.resolveTemplatePath(projectCode, active.template.template_file_path);

    let sample = null;
    if (body.document_id) {
      sample = await coverPageService.getCoverPageData(Number(body.document_id));
    }

    const analysis = await analyzeInWorker(fs.readFileSync(templatePath), { sample });

    // Optional AI step: labels the rules did not understand are put to Claude (needs ANTHROPIC_API_KEY).
    // Never fails the analysis; "ai": false in the request switches it off.
    analysis.report.ai = await require("../services/coverPageAiAssist").assistAnalysis(analysis, sample, { ai: body.ai });
    if (Number(body.total_pages_extra) > 0) {
      analysis.config.layout_config.total_pages_extra = Number(body.total_pages_extra);
    }
    // used for revisions that have no recorded purpose (imported history): "ISSUED FOR REVIEW (IFR)"
    if (typeof body.default_purpose === "string" && body.default_purpose.trim()) {
      analysis.config.layout_config.default_purpose = body.default_purpose.trim().slice(0, 120);
    }
    // values that are the same on every cover of the project: { "contract_no": "LNG19-00079" }
    if (body.constants && typeof body.constants === "object" && !Array.isArray(body.constants)) {
      analysis.config.layout_config.constants = body.constants;
    }

    let saved = false;
    if (body.save === true && (analysis.config.field_mappings.length || analysis.config.table_mappings.length)) {
      await projectCoverPageConfigService.saveConfig(projectId, analysis.config, req.user.user_id);
      saved = true;
    }

    res.json({ saved, config: analysis.config, report: analysis.report, pages: analysis.pages });
  } catch (error) {
    console.error("ANALYZE COVER PAGE TEMPLATE ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to analyse the cover-page template" });
  }
}

// POST /api/project-cover-page-configs/:projectId/ai-test   (admin)  -> { ok, model, error }
async function testAi(req, res) {
  try {
    if (!isAdmin(req)) return res.status(403).json({ message: "Only administrators can test the AI connection" });
    res.json(await require("../services/coverPageAiAssist").ping());
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
}

module.exports = { getConfig, updateConfig, analyzeConfig, testAi };
