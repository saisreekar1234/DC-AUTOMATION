// NOTE: this file intentionally uses NO backtick (template literal) strings,
// so it survives copy/paste from chat apps.

const pool = require("../config/database");
const coverPageService = require("../services/coverPageService");
const revisionService = require("../services/revisionService");
const projectMemberService = require("../services/projectMemberService");

const MAX_DOCUMENTS = 200;

const SQL_DOCS_BY_IDS =
  "SELECT id, project_id FROM documents " +
  "WHERE id = ANY($1::int[]) ORDER BY id";

const SQL_DOCS_BY_PROJECT =
  "SELECT id, project_id FROM documents " +
  "WHERE project_id = $1 ORDER BY id";

function isAdmin(req) {
  return String((req.user && req.user.role) || "").toLowerCase() === "admin";
}

// Raising revisions changes data, so it is limited to administrators and
// document controllers. Everyone with project access may still print covers.
function canLevelUp(req) {
  const role = String((req.user && req.user.role) || "").toLowerCase();
  return role === "admin" || role.indexOf("controller") !== -1;
}

// Decide which documents to work on and drop the ones the user may not touch.
async function resolveDocuments(req, body) {
  const document_ids = body.document_ids;
  const project_id = body.project_id;
  let rows;

  if (Array.isArray(document_ids) && document_ids.length) {
    const ids = [...new Set(document_ids.map(Number).filter(Number.isInteger))];
    const result = await pool.query(SQL_DOCS_BY_IDS, [ids]);
    rows = result.rows;
  } else if (project_id) {
    const result = await pool.query(SQL_DOCS_BY_PROJECT, [Number(project_id)]);
    rows = result.rows;
  } else {
    const error = new Error("Send document_ids (array) or project_id");
    error.statusCode = 400;
    throw error;
  }

  const allowed = [];
  const denied = [];
  const accessCache = new Map();

  for (const doc of rows) {
    let ok = isAdmin(req);

    if (!ok) {
      if (!accessCache.has(doc.project_id)) {
        const access = await projectMemberService.hasProjectAccess(
          doc.project_id,
          req.user.user_id
        );
        accessCache.set(doc.project_id, !!access);
      }
      ok = accessCache.get(doc.project_id);
    }

    if (ok) allowed.push(doc);
    else denied.push(doc);
  }

  return { allowed: allowed, denied: denied };
}

// Why the next revision is being raised: the latest customer transmittal of the document.
async function customerTransmittalReason(documentId) {
  try {
    const found = await pool.query(
      "SELECT id, project_id, document_number, customer_document_number, vendor_document_number FROM documents WHERE id = $1",
      [documentId]
    );
    if (!found.rows.length) return null;
    const { attachLatestTransmittals } = require("../services/documentTransmittalService");
    const latest = (await attachLatestTransmittals([found.rows[0]]))[0];
    if (!latest || !latest.latest_customer_transmittal_reference) return null;

    let text = "Customer transmittal " + latest.latest_customer_transmittal_reference;
    if (latest.latest_customer_transmittal_date) text += " dated " + latest.latest_customer_transmittal_date;
    if (latest.latest_customer_revision) text += " (Rev " + latest.latest_customer_revision + ")";
    if (latest.latest_customer_response_code) text += ", code " + latest.latest_customer_response_code;
    return text;
  } catch (error) {
    return null;
  }
}

// POST /api/cover-pages/bulk
// {
//   "document_ids": [1, 2, 3]        // OR "project_id": 5 (all its documents)
//   "level_up": {                    // optional: raise each document to its
//     "issue_purpose": "ISSUED FOR COMPANY APPROVAL (IFA)",  // next revision first
//     "reason_for_issue": "...",     // optional
//     "revision_date": "2026-07-02", // optional (default: today)
//     "status": "ISSUED"             // optional
//   }
// }
// Response: ONE pdf with every cover page.
// Headers: X-Cover-Count, X-Cover-Failures (URL-encoded JSON array)
async function bulkCoverPages(req, res) {
  try {
    const body = req.body || {};
    const level_up = body.level_up;

    if (level_up && !canLevelUp(req)) {
      return res.status(403).json({
        message: "Only administrators and document controllers can raise revisions",
      });
    }
    const resolved = await resolveDocuments(req, body);
    const allowed = resolved.allowed;
    const denied = resolved.denied;

    if (allowed.length > MAX_DOCUMENTS) {
      return res.status(400).json({
        message: "Maximum " + MAX_DOCUMENTS + " documents per request",
      });
    }

    if (!allowed.length) {
      return res.status(403).json({
        message: "No accessible documents found",
        denied: denied.map((d) => d.id),
      });
    }

    const failures = denied.map((d) => ({
      document_id: d.id,
      error: "No access to this project",
    }));

    let ids = allowed.map((d) => d.id);

    // 1) Level up revisions (uses each project's own revision rule)
    if (level_up && level_up.issue_purpose) {
      const ok = [];

      for (const doc of allowed) {
        try {
          let reason = level_up.reason_for_issue || null;
          if (!reason) {
            // "Comments per customer transmittal ADNOC-050 dated 05-Oct-2026 (Rev B)"
            reason = await customerTransmittalReason(doc.id);
          }
          await revisionService.createNextRevision(doc.id, {
            issue_purpose: level_up.issue_purpose,
            status: level_up.status || null,
            reason_for_issue: reason,
            revision_date:
              level_up.revision_date || new Date().toISOString().slice(0, 10),
            created_by: req.user.user_id,
          });
          ok.push(doc.id);
        } catch (error) {
          // Never print a cover page for a document whose level-up failed
          failures.push({
            document_id: doc.id,
            error: "Revision level-up failed: " + error.message,
          });
        }
      }

      ids = ok;
    }

    // 2) Cover pages from the (now current) database state
    const result = await coverPageService.generateBulkCoverPages(ids);
    failures.push(...result.failures);

    if (!result.bytes) {
      return res.status(409).json({
        message: "No cover pages could be generated",
        failures: failures,
      });
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      'inline; filename="cover-pages-' + result.count + '-documents.pdf"'
    );
    res.setHeader("X-Cover-Count", String(result.count));
    res.setHeader("X-Cover-Failures", encodeURIComponent(JSON.stringify(failures)));
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-Cover-Count, X-Cover-Failures, Content-Disposition"
    );
    res.send(Buffer.from(result.bytes));
  } catch (error) {
    console.error("BULK COVER PAGE ERROR:", error);

    if (!res.headersSent) {
      res.status(error.statusCode || 500).json({
        message: error.message || "Bulk cover page generation failed",
      });
    }
  }
}

module.exports = { bulkCoverPages };
