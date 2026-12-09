// NOTE: no backtick strings on purpose.

const documentPlanningService = require("../services/documentPlanningService");
const projectMemberService = require("../services/projectMemberService");

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function roleOf(req) {
  return String((req.user && req.user.role) || "").toLowerCase();
}

function isAdmin(req) {
  return roleOf(req) === "admin";
}

// administrators and document controllers may change planning data
function canManage(req) {
  return isAdmin(req) || roleOf(req).indexOf("controller") !== -1;
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function cleanDate(value, label) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !DATE_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw badRequest(label + " must be a date like 2026-12-31");
  }
  return value;
}

function cleanPlanning(body) {
  const out = {};

  if (body.responsible_person !== undefined) {
    const text = body.responsible_person === null ? "" : String(body.responsible_person).trim();
    if (text.length > 255) throw badRequest("Responsible person is too long (255 characters maximum)");
    out.responsible_person = text || null;
  }

  out.start_date = cleanDate(body.start_date, "Start date");
  out.due_date = cleanDate(body.due_date, "Due date");

  if (body.reminder_days !== undefined) {
    const days = Number(body.reminder_days);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      throw badRequest("Reminder days must be a whole number from 0 to 365");
    }
    out.reminder_days = days;
  }

  Object.keys(out).forEach(function (key) {
    if (out[key] === undefined) delete out[key];
  });

  return out;
}

async function userCanSee(req, projectId, cache) {
  if (isAdmin(req)) return true;
  if (!cache.has(projectId)) {
    cache.set(projectId, !!(await projectMemberService.hasProjectAccess(projectId, req.user.user_id)));
  }
  return cache.get(projectId);
}

// GET /api/document-planning?project_id=5
async function listPlanning(req, res) {
  try {
    const projectId = req.query.project_id || null;
    const data = await documentPlanningService.listPlanning(projectId);

    const cache = new Map();
    const items = [];
    for (const item of data.items) {
      if (await userCanSee(req, item.project_id, cache)) items.push(item);
    }

    res.json({ available: data.available, can_manage: canManage(req), items: items });
  } catch (error) {
    console.error("LIST DOCUMENT PLANNING ERROR:", error);
    res.status(500).json({ message: "Unable to load planning data" });
  }
}

// PATCH /api/document-planning/:documentId
// { responsible_person, start_date, due_date, reminder_days }  (send only what changed)
async function updatePlanning(req, res) {
  try {
    if (!canManage(req)) {
      return res.status(403).json({
        message: "Only administrators and document controllers can change planning data",
      });
    }

    const existing = await documentPlanningService.getPlanning(req.params.documentId);
    if (!existing) return res.status(404).json({ message: "Document not found" });

    if (!(await userCanSee(req, existing.project_id, new Map()))) {
      return res.status(403).json({ message: "You do not have access to this project" });
    }

    const changes = cleanPlanning(req.body || {});

    const start = changes.start_date !== undefined ? changes.start_date : existing.start_date;
    const due = changes.due_date !== undefined ? changes.due_date : existing.due_date;
    if (start && due && due < start) {
      return res.status(400).json({ message: "The due date cannot be before the start date" });
    }

    const updated = await documentPlanningService.updatePlanning(req.params.documentId, changes);
    res.json(updated);
  } catch (error) {
    if (error.statusCode === 400) return res.status(400).json({ message: error.message });
    if (error.code === "42703") {
      return res.status(409).json({
        message: "Planning columns are missing. Run database/migrations/011_document_planning.sql first.",
      });
    }
    console.error("UPDATE DOCUMENT PLANNING ERROR:", error);
    res.status(500).json({ message: "Unable to save planning data" });
  }
}

module.exports = { listPlanning, updatePlanning };
