// Document register
//   - register with search, filters (project, status, revision, customer number, responsible
//     person, due date) and sorting
//   - responsible person, start date, due date and reminders (overdue / due soon)
//   - document details: current revision, full revision history, planning editor,
//     "raise to next revision", cover page PDF
//   - bulk cover pages (one merged PDF) with optional revision level-up
//   - Excel / MDR import, and download of the uploaded MDR files (MDR Files button)
//
// NOTE: written without backtick (template literal) strings on purpose, so the file
// survives copy/paste from chat apps.

import { useEffect, useMemo, useState } from "react";

import api from "../api";
import { useAuth } from "../context/AuthContext";
import DocumentExcelImportModal from "./DocumentExcelImportModal";
import {
  BulkCoverPagePanel,
  GenerateCoverPageButton,
  readApiError,
} from "./CoverPageActions";
import MdrFilesPanel from "./MdrFilesPanel";
import "./document-planning.css";

// ============================================================
// SETTINGS
// ============================================================

// A document whose status contains one of these words is finished: no reminders for it.
const DONE_WORDS = ["APPROV", "ISSUED", "CLOSED", "COMPLETE", "CANCEL"];

// Used when a document has a due date but no reminder period stored.
const DEFAULT_REMINDER_DAYS = 7;

const DAY_MS = 86400000;

const PURPOSE_SUGGESTIONS = [
  "ISSUED FOR REVIEW (ICR)",
  "ISSUED FOR COMPANY APPROVAL (IFA)",
  "ISSUED FOR INFORMATION (IFI)",
  "ISSUED FOR CONSTRUCTION (IFC)",
  "ISSUED FOR USE (IFU)",
];

// ============================================================
// SMALL HELPERS
// ============================================================

// "2026-12-18" (or an ISO timestamp) -> whole days since 1970, ignoring time zones
function dayNumber(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return null;
  return Math.floor(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS
  );
}

function todayNumber() {
  const now = new Date();
  return Math.floor(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS
  );
}

function todayText() {
  return new Date().toISOString().slice(0, 10);
}

// Lower-case, one space between words, and every hyphen look-alike turned into "-".
// Document numbers copied from PDF / Excel often contain a non-breaking hyphen or an
// en dash, which made a normal search for "SDOC-30201" find nothing.
function normText(value) {
  return String(value === null || value === undefined ? "" : value)
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function statusOf(document) {
  return String(
    document.current_revision_status || document.revision_status || document.status || document.current_status || ""
  ).toUpperCase();
}

function revisionOf(document) {
  return String(
    document.current_revision_code ||
      (document.currentRevision && document.currentRevision.revision_code) ||
      document.revision_code ||
      ""
  ).trim();
}

function stageOf(document) {
  return String(
    document.current_revision_stage || document.revision_stage || document.stage || ""
  ).trim();
}

function customerNumberOf(document) {
  return String(document.customer_document_number || "").trim();
}

function projectLabelOf(document) {
  const label = document.project_code || document.project_name || document.project_id;
  return label === null || label === undefined ? "" : String(label);
}

function isDone(document) {
  const status = statusOf(document);
  return DONE_WORDS.some(function (word) {
    return status.indexOf(word) !== -1;
  });
}

// The name set on this screen (planning) wins, then the person the workflow assigned,
// then the name that came from the Excel register.
function responsibleOf(document) {
  return String(
    document.planning_responsible ||
      document.active_responsible_person ||
      document.responsible_person ||
      ""
  ).trim();
}

// "Sai P." and "SAI P." and "sai  p." are the same person
function personKey(name) {
  return normText(name);
}

// state: NONE (no due date) | DONE | OVERDUE | DUE_SOON | ON_TRACK
function getDueInfo(document) {
  const due = dayNumber(document.due_date);
  if (due === null) return { state: "NONE", days: null };
  if (isDone(document)) return { state: "DONE", days: null };

  const days = due - todayNumber();
  const reminder = Number.isFinite(Number(document.reminder_days))
    ? Number(document.reminder_days)
    : DEFAULT_REMINDER_DAYS;

  if (days < 0) return { state: "OVERDUE", days: Math.abs(days) };
  if (days <= reminder) return { state: "DUE_SOON", days: days };
  return { state: "ON_TRACK", days: days };
}

function dueLabel(info) {
  if (!info || info.state === "NONE") return "";
  if (info.state === "DONE") return "Completed";
  if (info.state === "OVERDUE") return "Overdue " + info.days + "d";
  if (info.state === "DUE_SOON") return info.days === 0 ? "Due today" : "Due in " + info.days + "d";
  return "On track";
}

function mergePlanning(document, plan) {
  if (!plan) return document;

  return Object.assign({}, document, {
    planning_responsible: plan.responsible_person || "",
    start_date: plan.start_date,
    due_date: plan.due_date,
    reminder_days: plan.reminder_days,
  });
}

function formatStatus(value) {
  return String(value || "")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .toLowerCase()
    .replace(/\b\w/g, function (letter) {
      return letter.toUpperCase();
    });
}

function formatDate(value) {
  if (!value) return "—";

  // plain dates are formatted in UTC so they never shift by a day
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
    return new Date(value + "T00:00:00Z").toLocaleDateString("en-GB", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);

  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

// Latest customer transmittal / Sulzer submission, as short display lines
function customerTransmittalLine(document) {
  const parts = [];
  if (document.latest_customer_transmittal_date) parts.push(formatDate(document.latest_customer_transmittal_date));
  if (document.latest_customer_revision) parts.push("Rev " + document.latest_customer_revision);
  return parts.join(" · ");
}

function sulzerSubmissionLine(document) {
  const parts = [];
  if (document.latest_sulzer_submission_date) parts.push(formatDate(document.latest_sulzer_submission_date));
  if (document.latest_sulzer_submission_revision) parts.push("Rev " + document.latest_sulzer_submission_revision);
  return parts.join(" · ");
}

function naturalCompare(a, b) {
  return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true, sensitivity: "base" });
}

function rowsOf(payload) {
  if (Array.isArray(payload)) return payload;
  return (
    (payload && (payload.documents || payload.data || payload.rows)) || []
  );
}

// everything a search can match, in one normalised string
function searchTextOf(document) {
  return normText(
    [
      document.document_number,
      document.customer_document_number,
      document.vendor_document_number,
      document.title,
      revisionOf(document),
      statusOf(document),
      formatStatus(statusOf(document)),
      stageOf(document),
      projectLabelOf(document),
      document.project_id,
      responsibleOf(document),
      document.latest_customer_response_code,
      document.latest_customer_response_type,
      document.latest_customer_transmittal_reference,
      document.latest_customer_revision,
      document.latest_sulzer_transmittal_number,
    ].join(" | ")
  );
}

// ============================================================
// DOCUMENTS PAGE
// ============================================================

export default function Documents({ projectId = null }) {
  const auth = useAuth();
  const role = String((auth && auth.user && auth.user.role) || "").toLowerCase();
  const canManage = role === "admin" || role.indexOf("controller") !== -1;

  const scopedProjectId =
    projectId && typeof projectId === "object" ? projectId.id : projectId;

  // ---------------- data
  const [documents, setDocuments] = useState([]);
  const [planning, setPlanning] = useState({});
  const [planningAvailable, setPlanningAvailable] = useState(false);
  const [selectedDocument, setSelectedDocument] = useState(null);

  // ---------------- loading / messages
  const [loading, setLoading] = useState(true);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // ---------------- filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [projectFilter, setProjectFilter] = useState("ALL");
  const [revisionFilter, setRevisionFilter] = useState("ALL");
  const [customerFilter, setCustomerFilter] = useState("ALL");
  const [responsibleFilter, setResponsibleFilter] = useState("ALL");
  const [dueFilter, setDueFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("DEFAULT");

  // ---------------- selection / dialogs
  const [selectedIds, setSelectedIds] = useState([]);
  const [showCoverPanel, setShowCoverPanel] = useState(false);
  const [showExcelImport, setShowExcelImport] = useState(false);
  const [showMdrFiles, setShowMdrFiles] = useState(false);

  // ==========================================================
  // LOAD
  // ==========================================================

  async function loadPlanning() {
    try {
      const query = scopedProjectId ? "?project_id=" + scopedProjectId : "";
      const response = await api.get("/document-planning" + query);
      const items = (response.data && response.data.items) || [];
      const map = {};

      items.forEach(function (item) {
        map[item.document_id] = item;
      });

      setPlanning(map);
      setPlanningAvailable(Boolean(response.data && response.data.available));
    } catch (err) {
      // backend part not installed yet -> the register still works without planning columns
      setPlanning({});
      setPlanningAvailable(false);
    }
  }

  async function loadDocuments() {
    try {
      setLoading(true);
      setError("");

      const query = scopedProjectId ? "?project_id=" + scopedProjectId : "";
      const response = await api.get("/documents" + query);
      setDocuments(rowsOf(response.data));

      await loadPlanning();
    } catch (err) {
      console.error("LOAD DOCUMENTS ERROR:", err);
      setDocuments([]);
      setError(
        (err.response && err.response.data && err.response.data.message) ||
          "Unable to load documents."
      );
    } finally {
      setLoading(false);
    }
  }

  async function openDocument(id) {
    try {
      setDetailsLoading(true);
      setError("");

      const response = await api.get("/documents/" + id);
      const payload = response.data;
      const document = (payload && (payload.document || payload.data)) || payload;

      setSelectedDocument(document);
    } catch (err) {
      console.error("LOAD DOCUMENT DETAILS ERROR:", err);
      setError(
        (err.response && err.response.data && err.response.data.message) ||
          "Unable to load document details."
      );
    } finally {
      setDetailsLoading(false);
    }
  }

  useEffect(
    function () {
      loadDocuments();
    },
    [scopedProjectId]
  );

  // global search box in the header
  useEffect(function () {
    function handleGlobalSearch(event) {
      setSearch(String(event.detail || ""));
    }

    window.addEventListener("dc-global-search", handleGlobalSearch);

    // storage can be blocked (private mode) - the page must still work
    try {
      const pending = localStorage.getItem("dc_global_document_search");
      if (pending) {
        setSearch(pending);
        localStorage.removeItem("dc_global_document_search");
      }
    } catch (ignore) {
      // ignore
    }

    return function () {
      window.removeEventListener("dc-global-search", handleGlobalSearch);
    };
  }, []);

  // ==========================================================
  // DERIVED DATA
  // ==========================================================

  // documents + planning data, with the due status and the search text worked out once
  const rows = useMemo(
    function () {
      return documents.map(function (document) {
        const merged = mergePlanning(document, planning[document.id]);
        return Object.assign({}, merged, {
          _due: getDueInfo(merged),
          _search: searchTextOf(merged),
        });
      });
    },
    [documents, planning]
  );

  // [{ value: "12", label: "2616002" }]
  const projects = useMemo(
    function () {
      const seen = {};
      const list = [];

      rows.forEach(function (item) {
        const id = item.project_id;
        if (id === null || id === undefined || id === "" || seen[id]) return;
        seen[id] = true;
        list.push({ value: String(id), label: projectLabelOf(item) || "Project " + id });
      });

      return list.sort(function (a, b) {
        return a.label.localeCompare(b.label, undefined, { numeric: true });
      });
    },
    [rows]
  );

  const statuses = useMemo(
    function () {
      const values = rows.map(statusOf).filter(Boolean);
      return Array.from(new Set(values)).sort();
    },
    [rows]
  );

  const revisionCodes = useMemo(
    function () {
      const values = rows.map(revisionOf).filter(Boolean);
      return Array.from(new Set(values)).sort(function (a, b) {
        return a.localeCompare(b, undefined, { numeric: true });
      });
    },
    [rows]
  );

  // one entry per person, even when the spelling differs ("Sai P." / "SAI P.")
  const peopleOptions = useMemo(
    function () {
      const seen = {};
      const list = [];

      rows.forEach(function (item) {
        const name = responsibleOf(item);
        const key = personKey(name);
        if (!key || seen[key]) return;
        seen[key] = true;
        list.push({ value: key, label: name });
      });

      return list.sort(function (a, b) {
        return a.label.localeCompare(b.label);
      });
    },
    [rows]
  );

  const people = useMemo(
    function () {
      return peopleOptions.map(function (item) {
        return item.label;
      });
    },
    [peopleOptions]
  );

  const overdueCount = rows.filter(function (item) {
    return item._due.state === "OVERDUE";
  }).length;

  const dueSoonCount = rows.filter(function (item) {
    return item._due.state === "DUE_SOON";
  }).length;

  const filteredDocuments = useMemo(
    function () {
      // every word typed must be found somewhere in the document's data
      const terms = normText(search).split(" ").filter(Boolean);

      const list = rows.filter(function (document) {
        for (let i = 0; i < terms.length; i++) {
          if (document._search.indexOf(terms[i]) === -1) return false;
        }

        if (
          projectFilter !== "ALL" &&
          String(document.project_id) !== String(projectFilter)
        ) {
          return false;
        }

        if (statusFilter !== "ALL" && statusOf(document) !== statusFilter) {
          return false;
        }

        if (revisionFilter !== "ALL" && revisionOf(document) !== revisionFilter) {
          return false;
        }

        if (customerFilter === "WITH" && !customerNumberOf(document)) return false;
        if (customerFilter === "MISSING" && customerNumberOf(document)) return false;

        const person = responsibleOf(document);

        if (responsibleFilter === "UNASSIGNED" && person) {
          return false;
        }

        if (
          responsibleFilter !== "ALL" &&
          responsibleFilter !== "UNASSIGNED" &&
          personKey(person) !== responsibleFilter
        ) {
          return false;
        }

        if (dueFilter === "OVERDUE" && document._due.state !== "OVERDUE") return false;
        if (dueFilter === "DUE_SOON" && document._due.state !== "DUE_SOON") return false;
        if (dueFilter === "ATTENTION" &&
          document._due.state !== "OVERDUE" && document._due.state !== "DUE_SOON") return false;
        if (dueFilter === "NO_DATE" && document._due.state !== "NONE") return false;

        return true;
      });

      if (sortBy === "DEFAULT") {
        list.sort(function (a, b) {
          return naturalCompare(a.document_number, b.document_number) || Number(a.id) - Number(b.id);
        });
      } else if (sortBy === "DUE") {
        list.sort(function (a, b) {
          const x = dayNumber(a.due_date);
          const y = dayNumber(b.due_date);
          if (x === null && y === null) return 0;
          if (x === null) return 1;
          if (y === null) return -1;
          return x - y;
        });
      } else if (sortBy === "NUMBER") {
        list.sort(function (a, b) {
          return String(a.document_number || "").localeCompare(
            String(b.document_number || ""),
            undefined,
            { numeric: true }
          );
        });
      } else if (sortBy === "PERSON") {
        list.sort(function (a, b) {
          const x = responsibleOf(a);
          const y = responsibleOf(b);
          if (!x && !y) return 0;
          if (!x) return 1;
          if (!y) return -1;
          return x.localeCompare(y);
        });
      } else if (sortBy === "REVISION") {
        list.sort(function (a, b) {
          return revisionOf(a).localeCompare(revisionOf(b), undefined, { numeric: true });
        });
      }

      return list;
    },
    [rows, search, projectFilter, statusFilter, revisionFilter, customerFilter, responsibleFilter, dueFilter, sortBy]
  );

  const filtersActive =
    search ||
    projectFilter !== "ALL" ||
    statusFilter !== "ALL" ||
    revisionFilter !== "ALL" ||
    customerFilter !== "ALL" ||
    responsibleFilter !== "ALL" ||
    dueFilter !== "ALL" ||
    sortBy !== "DEFAULT";

  function resetFilters() {
    setSearch("");
    setProjectFilter("ALL");
    setStatusFilter("ALL");
    setRevisionFilter("ALL");
    setCustomerFilter("ALL");
    setResponsibleFilter("ALL");
    setDueFilter("ALL");
    setSortBy("DEFAULT");
  }

  // ==========================================================
  // SELECTION
  // ==========================================================

  function toggleSelected(id) {
    setSelectedIds(function (current) {
      return current.indexOf(id) !== -1
        ? current.filter(function (item) {
            return item !== id;
          })
        : current.concat([id]);
    });
  }

  const allVisibleSelected =
    filteredDocuments.length > 0 &&
    filteredDocuments.every(function (item) {
      return selectedIds.indexOf(item.id) !== -1;
    });

  function toggleAllVisible() {
    setSelectedIds(
      allVisibleSelected
        ? []
        : filteredDocuments.map(function (item) {
            return item.id;
          })
    );
  }

  // ==========================================================
  // DETAILS CALLBACKS
  // ==========================================================

  function handlePlanningSaved(item) {
    setPlanning(function (current) {
      const next = Object.assign({}, current);
      next[item.document_id] = item;
      return next;
    });
    setNotice("Planning saved.");
  }

  async function handleRevisionRaised(documentId) {
    setNotice("Revision raised. The register has been refreshed.");
    await loadDocuments();
    await openDocument(documentId);
  }

  // the open details panel always shows the merged (document + planning) data
  const detailsDocument = selectedDocument
    ? mergePlanning(selectedDocument, planning[selectedDocument.id])
    : null;

  // ==========================================================
  // RENDER
  // ==========================================================

  return (
    <section className="documents-page">
      {error && (
        <div className="error-banner">
          <strong>Error:</strong>
          <span>{error}</span>
          <button className="error-close" onClick={function () { setError(""); }}>
            ×
          </button>
        </div>
      )}

      {notice && (
        <div className="dp-notice">
          <span>{notice}</span>
          <button onClick={function () { setNotice(""); }}>×</button>
        </div>
      )}

      {/* ---------------- summary ---------------- */}
      <div className="documents-summary">
        <DocumentMetric label="Total Documents" value={rows.length} icon="▤" />
        <DocumentMetric label="Visible" value={filteredDocuments.length} icon="◉" />
        <DocumentMetric label="Projects" value={projects.length} icon="⌂" />
        <DocumentMetric
          label="Current Revisions"
          value={
            rows.filter(function (item) {
              return item.current_revision_id || revisionOf(item);
            }).length
          }
          icon="✓"
        />
        {planningAvailable && (
          <DocumentMetric label="Overdue" value={overdueCount} icon="!" tone="danger" />
        )}
        {planningAvailable && (
          <DocumentMetric label="Due Soon" value={dueSoonCount} icon="⏰" tone="warning" />
        )}
      </div>

      {/* ---------------- reminders ---------------- */}
      {planningAvailable && overdueCount + dueSoonCount > 0 && (
        <div className="dp-reminder">
          <div>
            <strong>Reminders</strong>
            <span>
              {overdueCount > 0 && overdueCount + " overdue"}
              {overdueCount > 0 && dueSoonCount > 0 && " · "}
              {dueSoonCount > 0 && dueSoonCount + " due soon"}
            </span>
          </div>
          <div className="dp-reminder-actions">
            {overdueCount > 0 && (
              <button onClick={function () { setDueFilter("OVERDUE"); }}>Show overdue</button>
            )}
            {dueSoonCount > 0 && (
              <button onClick={function () { setDueFilter("DUE_SOON"); }}>Show due soon</button>
            )}
          </div>
        </div>
      )}

      {/* ---------------- register ---------------- */}
      <section className="panel documents-panel">
        <div className="documents-toolbar">
          <div>
            <h3>Document Register</h3>
            <p>Search, plan and review project documents.</p>
          </div>

          <div className="documents-toolbar-actions">
            <span className="document-count">{filteredDocuments.length} documents</span>

            {selectedIds.length > 0 && (
              <button
                className="dp-ghost-button"
                onClick={function () { setSelectedIds([]); }}
                title="Clear the selection"
              >
                Clear ({selectedIds.length})
              </button>
            )}

            <button
              className="upload-button"
              onClick={function () { setShowCoverPanel(true); }}
              disabled={!selectedIds.length}
              title="Generate cover pages for the selected documents"
            >
              Cover Pages ({selectedIds.length})
            </button>

            <button
              className="dp-ghost-button"
              onClick={function () { setShowMdrFiles(true); }}
              title="Download the Excel files that were uploaded as MDR"
            >
              MDR Files
            </button>

            <button
              className="upload-button"
              onClick={function () {
                setError("");
                setShowExcelImport(true);
              }}
            >
              <span>＋</span>
              Import MDR
            </button>
          </div>
        </div>

        {/* ---------------- filters ---------------- */}
        <div className="document-filters">
          <div className="document-search">
            <span>⌕</span>
            <input
              type="text"
              value={search}
              onChange={function (event) { setSearch(event.target.value); }}
              placeholder="Search number, title, revision, status, person..."
            />
            {search && <button onClick={function () { setSearch(""); }}>×</button>}
          </div>

          <select
            value={projectFilter}
            onChange={function (event) { setProjectFilter(event.target.value); }}
          >
            <option value="ALL">All Projects</option>
            {projects.map(function (project) {
              return (
                <option key={project.value} value={project.value}>
                  {project.label}
                </option>
              );
            })}
          </select>

          <select
            value={statusFilter}
            onChange={function (event) { setStatusFilter(event.target.value); }}
          >
            <option value="ALL">All Statuses</option>
            {statuses.map(function (status) {
              return (
                <option key={status} value={status}>
                  {formatStatus(status)}
                </option>
              );
            })}
          </select>

          <select
            value={revisionFilter}
            onChange={function (event) { setRevisionFilter(event.target.value); }}
          >
            <option value="ALL">All Revisions</option>
            {revisionCodes.map(function (code) {
              return (
                <option key={code} value={code}>
                  Rev. {code}
                </option>
              );
            })}
          </select>

          <select
            value={customerFilter}
            onChange={function (event) { setCustomerFilter(event.target.value); }}
          >
            <option value="ALL">Customer Doc: any</option>
            <option value="WITH">Has customer number</option>
            <option value="MISSING">No customer number</option>
          </select>

          <select
            value={responsibleFilter}
            onChange={function (event) { setResponsibleFilter(event.target.value); }}
          >
            <option value="ALL">All People</option>
            <option value="UNASSIGNED">Unassigned</option>
            {peopleOptions.map(function (person) {
              return (
                <option key={person.value} value={person.value}>
                  {person.label}
                </option>
              );
            })}
          </select>

          {planningAvailable && (
            <select
              value={dueFilter}
              onChange={function (event) { setDueFilter(event.target.value); }}
            >
              <option value="ALL">Any Due Date</option>
              <option value="ATTENTION">Needs attention</option>
              <option value="OVERDUE">Overdue</option>
              <option value="DUE_SOON">Due soon</option>
              <option value="NO_DATE">No due date</option>
            </select>
          )}

          <select
            value={sortBy}
            onChange={function (event) { setSortBy(event.target.value); }}
            title="Sort the register"
          >
            <option value="DEFAULT">Sort: document number (A-Z)</option>
            {planningAvailable && <option value="DUE">Sort: due date</option>}
            <option value="REVISION">Sort: revision</option>
            <option value="PERSON">Sort: responsible person</option>
          </select>

          {filtersActive && (
            <button className="reset-filter-button" onClick={resetFilters}>
              Reset
            </button>
          )}
        </div>

        {/* ---------------- table ---------------- */}
        {loading ? (
          <div className="documents-empty">
            <div className="loading-spinner"></div>
            <strong>Loading documents...</strong>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="documents-empty">
            <div className="empty-icon">▤</div>
            <strong>No documents found</strong>
            <span>
              {rows.length === 0
                ? "No documents are available yet."
                : "Try changing your search or filters."}
            </span>
          </div>
        ) : (
          <div className="table-container">
            <table className="documents-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      title="Select all visible documents"
                    />
                  </th>
                  <th>Document Number</th>
                  <th>Title</th>
                  <th>Customer Document</th>
                  <th>Vendor Document</th>
                  <th>Latest Customer Transmittal</th>
                  <th>Customer Rev.</th>
                  <th>Latest Sulzer Submission</th>
                  <th>Project</th>
                  <th>Revision</th>
                  <th>Stage</th>
                  <th>Status</th>
                  <th>Responsible Person</th>
                  {planningAvailable && <th>Start Date</th>}
                  {planningAvailable && <th>Due Date</th>}
                  <th>Updated</th>
                  <th></th>
                </tr>
              </thead>

              <tbody>
                {filteredDocuments.map(function (document) {
                  return (
                    <DocumentRow
                      key={document.id}
                      document={document}
                      showPlanning={planningAvailable}
                      selected={selectedIds.indexOf(document.id) !== -1}
                      onToggle={function () { toggleSelected(document.id); }}
                      onView={function () { openDocument(document.id); }}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---------------- details ---------------- */}
      {detailsLoading && (
        <section className="panel document-details-panel">
          <div className="documents-empty">
            <div className="loading-spinner"></div>
            Loading document details...
          </div>
        </section>
      )}

      {detailsDocument && !detailsLoading && (
        <DocumentDetails
          document={detailsDocument}
          canManage={canManage}
          planningAvailable={planningAvailable}
          people={people}
          onClose={function () { setSelectedDocument(null); }}
          onPlanningSaved={handlePlanningSaved}
          onRevisionRaised={function () { handleRevisionRaised(detailsDocument.id); }}
        />
      )}

      {/* ---------------- dialogs ---------------- */}
      {showCoverPanel && (
        <BulkCoverPagePanel
          documents={rows}
          selectedIds={selectedIds}
          onClose={function () { setShowCoverPanel(false); }}
          onDone={loadDocuments}
        />
      )}

      {showExcelImport && (
        <DocumentExcelImportModal
          projectId={scopedProjectId}
          onClose={function () { setShowExcelImport(false); }}
          onImported={function () {
            setShowExcelImport(false);
            setNotice("MDR imported. The uploaded file can be downloaded again from MDR Files.");
            loadDocuments();
          }}
        />
      )}

      {showMdrFiles && (
        <MdrFilesPanel
          projectId={scopedProjectId}
          onClose={function () { setShowMdrFiles(false); }}
        />
      )}
    </section>
  );
}

// ============================================================
// DOCUMENT ROW
// ============================================================

function DocumentRow({ document, showPlanning, selected, onToggle, onView }) {
  const status = statusOf(document) || "UNKNOWN";
  const stage = stageOf(document) || "—";
  const person = responsibleOf(document);

  return (
    <tr className={document._due.state === "OVERDUE" ? "dp-row-overdue" : ""}>
      <td>
        <input type="checkbox" checked={selected} onChange={onToggle} />
      </td>

      <td>
        <div className="document-number-cell">
          <strong>{document.document_number || "—"}</strong>
          <span>ID #{document.id}</span>
        </div>
      </td>

      <td>
        <div className="document-title-cell">
          <strong>{document.title || "Untitled document"}</strong>
        </div>
      </td>

      <td>
        <span className="customer-document-number">
          {customerNumberOf(document) || "—"}
        </span>
      </td>

      <td>
        <span className="customer-document-number">
          {document.vendor_document_number || "—"}
        </span>
      </td>

      <td>
        {document.latest_customer_transmittal_reference ? (
          <div className="document-number-cell">
            <strong>{document.latest_customer_transmittal_reference}</strong>
            <span>{document.latest_customer_transmittal_date ? formatDate(document.latest_customer_transmittal_date) : "No date"}</span>
            {document.latest_customer_response_code && (
              <span>
                {"Code " + document.latest_customer_response_code}
                {document.latest_customer_response_type ? " · " + formatStatus(document.latest_customer_response_type) : ""}
              </span>
            )}
            {document.latest_customer_transmittal_source === "UPLOADED_TRANSMITTAL" && (
              <span>{document.latest_customer_response_processed ? "Response processed" : "Awaiting processing"}</span>
            )}
          </div>
        ) : (
          <span className="dp-muted">No transmittal yet</span>
        )}
      </td>

      <td>
        {document.latest_customer_revision ? (
          <div className="document-number-cell">
            <strong>{document.latest_customer_revision}</strong>
            {document.latest_customer_revision_match_status && <span>{formatStatus(document.latest_customer_revision_match_status)}</span>}
          </div>
        ) : "—"}
      </td>

      <td>
        {document.latest_sulzer_transmittal_number || document.latest_sulzer_submission_date ? (
          <div className="document-number-cell">
            <strong>{document.latest_sulzer_transmittal_number || "—"}</strong>
            <span>{sulzerSubmissionLine(document)}</span>
          </div>
        ) : (
          <span className="dp-muted">Not submitted</span>
        )}
      </td>

      <td>
        <span className="project-badge">{projectLabelOf(document) || "—"}</span>
      </td>

      <td>
        <span className="revision-badge">{revisionOf(document) || "—"}</span>
      </td>

      <td>
        <StageBadge stage={stage} />
      </td>

      <td>
        <DocumentStatus status={status} />
      </td>

      <td>
        <span className={person ? "responsible-person-cell" : "responsible-person-cell dp-muted"}>
          {person || "Unassigned"}
        </span>
      </td>

      {showPlanning && (
        <td>
          <span className="updated-date">{formatDate(document.start_date)}</span>
        </td>
      )}

      {showPlanning && (
        <td>
          <div className="dp-due-cell">
            <span className="updated-date">{formatDate(document.due_date)}</span>
            <DueBadge info={document._due} />
          </div>
        </td>
      )}

      <td>
        <span className="updated-date">{formatDate(document.updated_at)}</span>
      </td>

      <td>
        <div className="dp-row-actions">
          <GenerateCoverPageButton documentId={document.id} />
          <button className="view-button" onClick={onView}>
            View →
          </button>
        </div>
      </td>
    </tr>
  );
}

// ============================================================
// DOCUMENT DETAILS
// ============================================================

function DocumentDetails({
  document,
  canManage,
  planningAvailable,
  people,
  onClose,
  onPlanningSaved,
  onRevisionRaised,
}) {
  const [revisions, setRevisions] = useState([]);
  const [loadingRevisions, setLoadingRevisions] = useState(true);
  const [currentRevision, setCurrentRevision] = useState(null);
  const [loadingCurrentRevision, setLoadingCurrentRevision] = useState(true);

  // ---------------- revision history: GET /api/revisions/:documentId
  useEffect(
    function () {
      let cancelled = false;

      async function loadRevisions() {
        try {
          setLoadingRevisions(true);
          const response = await api.get("/revisions/" + document.id);
          const payload = response.data;
          const list = Array.isArray(payload)
            ? payload
            : (payload && (payload.revisions || payload.data)) || [];
          if (!cancelled) setRevisions(list);
        } catch (err) {
          console.error("LOAD REVISION HISTORY ERROR:", err);
          if (!cancelled) setRevisions([]);
        } finally {
          if (!cancelled) setLoadingRevisions(false);
        }
      }

      if (document && document.id) loadRevisions();

      return function () {
        cancelled = true;
      };
    },
    [document.id, document.current_revision_id]
  );

  // ---------------- current revision: GET /api/documents/:id/current-revision
  useEffect(
    function () {
      let cancelled = false;

      async function loadCurrentRevision() {
        try {
          setLoadingCurrentRevision(true);
          const response = await api.get("/documents/" + document.id + "/current-revision");
          const payload = response.data;
          const revision =
            (payload && (payload.revision || payload.current_revision || payload.data)) ||
            payload;
          if (!cancelled) setCurrentRevision(revision);
        } catch (err) {
          console.error("LOAD CURRENT REVISION ERROR:", err);
          if (!cancelled) setCurrentRevision(null);
        } finally {
          if (!cancelled) setLoadingCurrentRevision(false);
        }
      }

      if (document && document.id) loadCurrentRevision();

      return function () {
        cancelled = true;
      };
    },
    [document.id, document.current_revision_id]
  );

  const currentRevisionCode =
    (currentRevision && currentRevision.revision_code) || revisionOf(document) || "—";

  const currentRevisionStatus =
    (currentRevision && currentRevision.status) ||
    document.current_revision_status ||
    document.revision_status ||
    document.status ||
    "UNKNOWN";

  const currentRevisionStage =
    (currentRevision && currentRevision.revision_stage) || stageOf(document) || "—";

  const due = getDueInfo(document);
  const person = responsibleOf(document);

  return (
    <section className="panel document-details-panel">
      {/* ---------------- header ---------------- */}
      <div className="document-details-header">
        <div>
          <p className="eyebrow">DOCUMENT #{document.id}</p>
          <h3>{document.document_number || "Document"}</h3>
          <p>{document.title || "Untitled document"}</p>
        </div>

        <div className="dp-header-actions">
          <GenerateCoverPageButton
            documentId={document.id}
            label="Generate Cover Page PDF"
            className="dp-primary-button"
          />
          <button className="close-button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {/* ---------------- metadata ---------------- */}
      <div className="document-details-grid">
        <DetailItem label="Document Number" value={document.document_number || "—"} />
        <DetailItem label="Customer Document" value={customerNumberOf(document) || "—"} />
        <DetailItem label="Vendor Document" value={document.vendor_document_number || "—"} />
        <DetailItem
          label="Latest Customer Transmittal"
          value={
            document.latest_customer_transmittal_reference
              ? document.latest_customer_transmittal_reference + (customerTransmittalLine(document) ? " (" + customerTransmittalLine(document) + ")" : "")
              : "—"
          }
        />
        <DetailItem
          label="Latest Sulzer Submission"
          value={
            document.latest_sulzer_transmittal_number
              ? document.latest_sulzer_transmittal_number + (sulzerSubmissionLine(document) ? " (" + sulzerSubmissionLine(document) + ")" : "")
              : "—"
          }
        />
        <DetailItem
          label="Project"
          value={document.project_code || document.project_name || document.project_id || "—"}
        />
        <DetailItem
          label="Current Revision"
          value={loadingCurrentRevision ? "Loading..." : currentRevisionCode}
        />
        <DetailItem
          label="Stage"
          value={loadingCurrentRevision ? "Loading..." : formatStatus(currentRevisionStage)}
        />
        <DetailItem
          label="Status"
          value={loadingCurrentRevision ? "Loading..." : formatStatus(currentRevisionStatus)}
        />
        <DetailItem label="Responsible Person" value={person || "Unassigned"} />
        {planningAvailable && <DetailItem label="Start Date" value={formatDate(document.start_date)} />}
        {planningAvailable && (
          <DetailItem
            label="Due Date"
            value={
              <span className="dp-due-cell">
                {formatDate(document.due_date)}
                <DueBadge info={due} />
              </span>
            }
          />
        )}
      </div>

      {/* ---------------- planning ---------------- */}
      {planningAvailable && (
        <PlanningPanel
          document={document}
          canManage={canManage}
          people={people}
          onSaved={onPlanningSaved}
        />
      )}

      {/* ---------------- current revision ---------------- */}
      <div className="current-revision-section">
        <div className="section-heading">
          <div>
            <h4>Current Revision</h4>
            <p>Current controlled revision of this document.</p>
          </div>
        </div>

        {loadingCurrentRevision ? (
          <div className="revision-loading">
            <div className="loading-spinner"></div>
            Loading current revision...
          </div>
        ) : (
          <div className="current-revision-card">
            <div className="current-revision-code">
              <span>REV</span>
              <strong>{currentRevisionCode}</strong>
            </div>

            <div className="current-revision-info">
              <div>
                <label>Stage</label>
                <strong>{formatStatus(currentRevisionStage)}</strong>
              </div>
              <div>
                <label>Status</label>
                <DocumentStatus status={currentRevisionStatus} />
              </div>
              <div>
                <label>Revision Date</label>
                <strong>{formatDate(currentRevision && currentRevision.revision_date)}</strong>
              </div>
              <div>
                <label>Issue Purpose</label>
                <strong>{(currentRevision && currentRevision.issue_purpose) || "—"}</strong>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ---------------- raise revision ---------------- */}
      {canManage && (
        <RaiseRevisionPanel
          document={document}
          currentRevisionCode={currentRevisionCode}
          onRaised={onRevisionRaised}
        />
      )}

      {/* ---------------- revision history ---------------- */}
      <div className="revision-history-section">
        <div className="section-heading">
          <div>
            <h4>Revision History</h4>
            <p>Complete revision trail for this document.</p>
          </div>
          <span className="document-count">{revisions.length} revisions</span>
        </div>

        {loadingRevisions ? (
          <div className="revision-loading">
            <div className="loading-spinner"></div>
            Loading revision history...
          </div>
        ) : revisions.length === 0 ? (
          <div className="revision-empty">
            <strong>No revision history found.</strong>
            <span>This document does not have revision records yet.</span>
          </div>
        ) : (
          <div className="revision-list">
            {revisions.map(function (revision) {
              return <RevisionRow key={revision.id} revision={revision} />;
            })}
          </div>
        )}
      </div>
    </section>
  );
}

// ============================================================
// PLANNING PANEL (responsible person, start date, due date, reminder)
// ============================================================

function PlanningPanel({ document, canManage, people, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [person, setPerson] = useState("");
  const [startDate, setStartDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [reminderDays, setReminderDays] = useState(String(DEFAULT_REMINDER_DAYS));

  function fillForm() {
    setPerson(document.planning_responsible || document.responsible_person || "");
    setStartDate(document.start_date || "");
    setDueDate(document.due_date || "");
    setReminderDays(
      Number.isFinite(Number(document.reminder_days))
        ? String(document.reminder_days)
        : String(DEFAULT_REMINDER_DAYS)
    );
  }

  useEffect(
    function () {
      fillForm();
      setEditing(false);
      setError("");
    },
    [document.id]
  );

  async function save() {
    if (startDate && dueDate && dueDate < startDate) {
      setError("The due date cannot be before the start date.");
      return;
    }

    try {
      setSaving(true);
      setError("");

      const response = await api.patch("/document-planning/" + document.id, {
        responsible_person: person.trim(),
        start_date: startDate || null,
        due_date: dueDate || null,
        reminder_days: Number(reminderDays || 0),
      });

      onSaved(response.data);
      setEditing(false);
    } catch (err) {
      setError(await readApiError(err, "Unable to save the planning data."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="dp-planning">
      <div className="section-heading">
        <div>
          <h4>Planning &amp; Reminders</h4>
          <p>Who is responsible, when work starts, when it is due, and when to be reminded.</p>
        </div>

        {canManage && !editing && (
          <button
            className="dp-ghost-button"
            onClick={function () {
              fillForm();
              setEditing(true);
            }}
          >
            Edit
          </button>
        )}
      </div>

      {!editing && (
        <div className="dp-planning-summary">
          <div>
            <label>Responsible Person</label>
            <strong>{responsibleOf(document) || "Unassigned"}</strong>
          </div>
          <div>
            <label>Start Date</label>
            <strong>{formatDate(document.start_date)}</strong>
          </div>
          <div>
            <label>Due Date</label>
            <strong>{formatDate(document.due_date)}</strong>
          </div>
          <div>
            <label>Reminder</label>
            <strong>
              {Number.isFinite(Number(document.reminder_days))
                ? document.reminder_days + " day(s) before due"
                : "—"}
            </strong>
          </div>
        </div>
      )}

      {editing && (
        <div className="dp-form">
          <label>
            Responsible person
            <input
              type="text"
              list="dp-people"
              value={person}
              maxLength={255}
              onChange={function (event) { setPerson(event.target.value); }}
              placeholder="Name of the person"
            />
            <datalist id="dp-people">
              {people.map(function (name) {
                return <option key={name} value={name} />;
              })}
            </datalist>
          </label>

          <label>
            Start date
            <input
              type="date"
              value={startDate}
              onChange={function (event) { setStartDate(event.target.value); }}
            />
          </label>

          <label>
            Due date
            <input
              type="date"
              value={dueDate}
              min={startDate || undefined}
              onChange={function (event) { setDueDate(event.target.value); }}
            />
          </label>

          <label>
            Remind me (days before due)
            <input
              type="number"
              min="0"
              max="365"
              value={reminderDays}
              onChange={function (event) { setReminderDays(event.target.value); }}
            />
          </label>

          {error && <div className="dp-form-error">{error}</div>}

          <div className="dp-form-actions">
            <button
              className="dp-ghost-button"
              onClick={function () {
                setEditing(false);
                setError("");
              }}
              disabled={saving}
            >
              Cancel
            </button>
            <button className="dp-primary-button" onClick={save} disabled={saving}>
              {saving ? "Saving..." : "Save planning"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================
// RAISE TO NEXT REVISION (administrators and document controllers)
// ============================================================

function RaiseRevisionPanel({ document, currentRevisionCode, onRaised }) {
  const [open, setOpen] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [reason, setReason] = useState("");
  const [revisionDate, setRevisionDate] = useState(todayText());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function raise() {
    if (!purpose.trim()) {
      setError("Enter the issue purpose for the new revision.");
      return;
    }

    const ok = window.confirm(
      "Raise " + (document.document_number || "this document") +
        " from revision " + currentRevisionCode + " to the next revision?"
    );
    if (!ok) return;

    try {
      setBusy(true);
      setError("");

      // one request: raises the revision using the project's rule and returns the new cover page
      const response = await api.post(
        "/cover-pages/bulk",
        {
          document_ids: [document.id],
          level_up: {
            issue_purpose: purpose.trim(),
            reason_for_issue: reason.trim() || null,
            revision_date: revisionDate || todayText(),
          },
        },
        { responseType: "blob" }
      );

      const type = (response.headers && response.headers["content-type"]) || "";
      if (type.indexOf("pdf") !== -1) {
        const url = URL.createObjectURL(new Blob([response.data], { type: "application/pdf" }));
        window.open(url, "_blank");
        setTimeout(function () {
          URL.revokeObjectURL(url);
        }, 60000);
      }

      setOpen(false);
      setPurpose("");
      setReason("");
      onRaised();
    } catch (err) {
      setError(await readApiError(err, "Unable to raise the revision."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dp-raise">
      <div className="section-heading">
        <div>
          <h4>Raise Revision</h4>
          <p>
            Create the next revision (for example {currentRevisionCode} to the next one) and print
            its cover page.
          </p>
        </div>

        {!open && (
          <button className="dp-primary-button" onClick={function () { setOpen(true); }}>
            Raise to next revision
          </button>
        )}
      </div>

      {open && (
        <div className="dp-form">
          <label className="dp-wide">
            Issue purpose *
            <input
              type="text"
              list="dp-purposes"
              value={purpose}
              onChange={function (event) { setPurpose(event.target.value); }}
              placeholder="e.g. ISSUED FOR COMPANY APPROVAL (IFA)"
            />
            <datalist id="dp-purposes">
              {PURPOSE_SUGGESTIONS.map(function (item) {
                return <option key={item} value={item} />;
              })}
            </datalist>
          </label>

          <label>
            Revision date
            <input
              type="date"
              value={revisionDate}
              onChange={function (event) { setRevisionDate(event.target.value); }}
            />
          </label>

          <label>
            Reason for issue (optional)
            <input
              type="text"
              value={reason}
              onChange={function (event) { setReason(event.target.value); }}
            />
          </label>

          {error && <div className="dp-form-error">{error}</div>}

          <div className="dp-form-actions">
            <button
              className="dp-ghost-button"
              onClick={function () {
                setOpen(false);
                setError("");
              }}
              disabled={busy}
            >
              Cancel
            </button>
            <button className="dp-primary-button" onClick={raise} disabled={busy}>
              {busy ? "Working..." : "Raise revision and print cover"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================
// REVISION ROW
// ============================================================

function RevisionRow({ revision }) {
  const status = revision.status || "UNKNOWN";
  const stage = revision.revision_stage || revision.stage || "—";
  const isCurrent = Boolean(revision.is_current);
  const who = revision.created_by_name || revision.submitted_by;

  return (
    <div className={"revision-row " + (isCurrent ? "current-revision" : "")}>
      <div className="revision-code-large">
        {revision.revision_code || revision.revision || "—"}
      </div>

      <div className="revision-main">
        <strong>{formatStatus(stage)}</strong>
        <span>
          {revision.issue_purpose || revision.reason_for_issue || "No issue purpose specified"}
        </span>
        {who && <span className="dp-muted">By {who}</span>}
      </div>

      <div className="revision-status-column">
        <DocumentStatus status={status} />
        {isCurrent && <span className="current-label">CURRENT</span>}
      </div>

      <div className="revision-date">
        {formatDate(revision.revision_date || revision.created_at)}
      </div>
    </div>
  );
}

// ============================================================
// SMALL COMPONENTS
// ============================================================

function DocumentMetric({ label, value, icon, tone }) {
  return (
    <div className={tone ? "document-metric dp-metric-" + tone : "document-metric"}>
      <div className="document-metric-icon">{icon}</div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </div>
  );
}

function DetailItem({ label, value }) {
  return (
    <div className="detail-item">
      <label>{label}</label>
      <strong>{value}</strong>
    </div>
  );
}

function DueBadge({ info }) {
  const label = dueLabel(info);
  if (!label) return null;

  return <span className={"dp-badge dp-badge-" + info.state.toLowerCase()}>{label}</span>;
}

function DocumentStatus({ status }) {
  const normalized = String(status || "UNKNOWN").toUpperCase();
  let className = "status-badge neutral";

  if (normalized === "APPROVED" || normalized === "COMPLETED") {
    className = "status-badge success";
  }

  if (
    normalized === "REVIEW" ||
    normalized === "IN_PROGRESS" ||
    normalized === "IN PROGRESS" ||
    normalized === "PENDING"
  ) {
    className = "status-badge warning";
  }

  if (normalized === "REJECTED" || normalized === "FAILED") {
    className = "status-badge danger";
  }

  return <span className={className}>{formatStatus(normalized)}</span>;
}

function StageBadge({ stage }) {
  const normalized = String(stage || "UNKNOWN").toUpperCase();
  let className = "stage-badge";

  if (normalized === "APPROVED") className += " stage-approved";
  if (normalized === "REVIEW") className += " stage-review";

  return <span className={className}>{formatStatus(normalized)}</span>;
}
