import {
  useEffect,
  useMemo,
  useState,
} from "react";

import api from "../api";
import DocumentExcelImportModal
  from "./DocumentExcelImportModal";
export default function Documents() {

  // ==========================================================
  // DOCUMENT STATE
  // ==========================================================

  const [documents, setDocuments] =
    useState([]);

  const [
    selectedDocument,
    setSelectedDocument,
  ] = useState(null);

  const [loading, setLoading] =
    useState(true);

  const [
    detailsLoading,
    setDetailsLoading,
  ] = useState(false);

  const [error, setError] =
    useState("");

  const [showExcelImport, setShowExcelImport] = useState(false);


  // ==========================================================
  // FILTER STATE
  // ==========================================================

  const [search, setSearch] =
    useState("");

  const [
    statusFilter,
    setStatusFilter,
  ] = useState("ALL");

  const [
    projectFilter,
    setProjectFilter,
  ] = useState("ALL");


  // ==========================================================
  // LOAD DOCUMENTS
  // ==========================================================

  async function loadDocuments() {

    try {

      setLoading(true);
      setError("");

      const response =
        await api.get("/documents");

      const payload =
        response.data;

      /*
       * Support:
       *
       * [
       *   {...}
       * ]
       *
       * OR
       *
       * {
       *   documents: [...]
       * }
       *
       * OR
       *
       * {
       *   data: [...]
       * }
       */

      const rows =
        Array.isArray(payload)
          ? payload
          : payload?.documents ||
            payload?.data ||
            payload?.rows ||
            [];

      setDocuments(rows);

    } catch (err) {

      console.error(
        "LOAD DOCUMENTS ERROR:",
        err
      );

      setDocuments([]);

      setError(
        err.response?.data?.message ||
        "Unable to load documents."
      );

    } finally {

      setLoading(false);

    }
  }


  // ==========================================================
  // OPEN DOCUMENT DETAILS
  // ==========================================================

  async function openDocument(id) {

    try {

      setDetailsLoading(true);
      setError("");

      /*
       * REAL BACKEND ROUTE:
       *
       * GET /api/documents/:id
       */

      const response =
        await api.get(
          `/documents/${id}`
        );

      const payload =
        response.data;

      const document =
        payload?.document ||
        payload?.data ||
        payload;

      setSelectedDocument(
        document
      );

    } catch (err) {

      console.error(
        "LOAD DOCUMENT DETAILS ERROR:",
        err
      );

      setError(
        err.response?.data?.message ||
        "Unable to load document details."
      );

    } finally {

      setDetailsLoading(false);

    }
  }


  // ==========================================================
  // INITIAL LOAD
  // ==========================================================

  useEffect(() => {

    loadDocuments();

  }, []);


  // ==========================================================
  // GLOBAL SEARCH
  // ==========================================================

  useEffect(() => {

    function handleGlobalSearch(event) {
      const value = String(event.detail || "");
      setSearch(value);
    }

    window.addEventListener("dc-global-search", handleGlobalSearch);

    const pendingSearch = localStorage.getItem("dc_global_document_search");

    if (pendingSearch) {
      setSearch(pendingSearch);
      localStorage.removeItem("dc_global_document_search");
    }

    return () => {
      window.removeEventListener("dc-global-search", handleGlobalSearch);
    };

  }, []);


  // ==========================================================
  // PROJECTS FROM CURRENT DATA
  // ==========================================================

  const projects = useMemo(() => {

    const values =
      documents
        .map(
          (item) =>
            item.project_id
        )
        .filter(
          (value) =>
            value !== null &&
            value !== undefined &&
            value !== ""
        );

    return [
      ...new Set(values),
    ].sort(
      (a, b) =>
        Number(a) -
        Number(b)
    );

  }, [documents]);


  // ==========================================================
  // STATUSES FROM CURRENT DATA
  // ==========================================================

  const statuses = useMemo(() => {

    const values =
      documents
        .map(
          (item) =>
            item.revision_status ||
            item.status ||
            item.current_status
        )
        .filter(Boolean)
        .map((value) =>
          String(value)
            .toUpperCase()
        );

    return [
      ...new Set(values),
    ].sort();

  }, [documents]);


  // ==========================================================
  // FILTER DOCUMENTS
  // ==========================================================

  const filteredDocuments =
    useMemo(() => {

      const query =
        search
          .trim()
          .toLowerCase();

      return documents.filter(
        (document) => {

          const documentNumber =
            String(
              document.document_number ||
              ""
            ).toLowerCase();

          const customerDocument =
            String(
              document.customer_document_number ||
              ""
            ).toLowerCase();

          const title =
            String(
              document.title ||
              ""
            ).toLowerCase();

          const matchesSearch =
            !query ||
            documentNumber.includes(
              query
            ) ||
            customerDocument.includes(
              query
            ) ||
            title.includes(
              query
            );

          const matchesProject =
            projectFilter ===
              "ALL" ||
            String(
              document.project_id
            ) ===
              String(
                projectFilter
              );

          const status =
            String(
              document.revision_status ||
              document.status ||
              document.current_status ||
              ""
            ).toUpperCase();

          const matchesStatus =
            statusFilter ===
              "ALL" ||
            status ===
              statusFilter;

          return (
            matchesSearch &&
            matchesProject &&
            matchesStatus
          );
        }
      );

    }, [
      documents,
      search,
      projectFilter,
      statusFilter,
    ]);


  // ==========================================================
  // RESET FILTERS
  // ==========================================================

  function resetFilters() {

    setSearch("");
    setProjectFilter("ALL");
    setStatusFilter("ALL");

  }


  // ==========================================================
  // ADD DOCUMENT
  // ==========================================================

  function handleAddDocument() {
    setError("");
    setShowExcelImport(true);
  }


  // ==========================================================
  // RENDER
  // ==========================================================

  return (

    <section className="documents-page">

      {/* ====================================================
          ERROR
          ==================================================== */}

      {error && (

        <div className="error-banner">

          <strong>
            Error:
          </strong>

          <span>
            {error}
          </span>

          <button
            className="error-close"
            onClick={() =>
              setError("")
            }
          >
            ×
          </button>

        </div>

      )}


      {/* ====================================================
          SUMMARY CARDS
          ==================================================== */}

      <div className="documents-summary">

        <DocumentMetric
          label="Total Documents"
          value={
            documents.length
          }
          icon="▤"
        />

        <DocumentMetric
          label="Visible"
          value={
            filteredDocuments.length
          }
          icon="◉"
        />

        <DocumentMetric
          label="Projects"
          value={
            projects.length
          }
          icon="⌂"
        />

        <DocumentMetric
          label="Current Revisions"
          value={
            documents.filter(
              (item) =>
                item.current_revision_id ||
                item.revision_code
            ).length
          }
          icon="✓"
        />

      </div>


      {/* ====================================================
          DOCUMENT REGISTER
          ==================================================== */}

      <section className="panel documents-panel">

        <div className="documents-toolbar">

          <div>

            <h3>
              Document Register
            </h3>

            <p>
              Search and review
              project documents.
            </p>

          </div>


          <div className="documents-toolbar-actions">

            <span className="document-count">
              {filteredDocuments.length}{" "}
              documents
            </span>

            <button
              className="upload-button"
              onClick={
                handleAddDocument
              }
            >
              <span>
                ＋
              </span>

              Import MDR
            </button>

          </div>

        </div>


        {/* ==================================================
            FILTERS
            ================================================== */}

        <div className="document-filters">

          {/* SEARCH */}

          <div className="document-search">

            <span>
              ⌕
            </span>

            <input
              type="text"
              value={search}
              onChange={(event) =>
                setSearch(
                  event.target.value
                )
              }
              placeholder="Search document number, title..."
            />

            {search && (

              <button
                onClick={() =>
                  setSearch("")
                }
              >
                ×
              </button>

            )}

          </div>


          {/* PROJECT */}

          <select
            value={
              projectFilter
            }
            onChange={(event) =>
              setProjectFilter(
                event.target.value
              )
            }
          >

            <option value="ALL">
              All Projects
            </option>

            {projects.map(
              (project) => (

                <option
                  key={project}
                  value={project}
                >
                  Project {project}
                </option>

              )
            )}

          </select>


          {/* STATUS */}

          <select
            value={
              statusFilter
            }
            onChange={(event) =>
              setStatusFilter(
                event.target.value
              )
            }
          >

            <option value="ALL">
              All Statuses
            </option>

            {statuses.map(
              (status) => (

                <option
                  key={status}
                  value={status}
                >
                  {formatStatus(
                    status
                  )}
                </option>

              )
            )}

          </select>


          {/* RESET */}

          {(search ||
            projectFilter !==
              "ALL" ||
            statusFilter !==
              "ALL") && (

            <button
              className="reset-filter-button"
              onClick={
                resetFilters
              }
            >
              Reset
            </button>

          )}

        </div>


        {/* ==================================================
            DOCUMENT TABLE
            ================================================== */}

        {loading ? (

          <div className="documents-empty">

            <div className="loading-spinner"></div>

            <strong>
              Loading documents...
            </strong>

          </div>

        ) : filteredDocuments.length ===
          0 ? (

          <div className="documents-empty">

            <div className="empty-icon">
              ▤
            </div>

            <strong>
              No documents found
            </strong>

            <span>
              {documents.length ===
              0
                ? "No documents are available for this project."
                : "Try changing your search or filters."
              }
            </span>

          </div>

        ) : (

          <div className="table-container">

            <table className="documents-table">

              <thead>

                <tr>

                  <th>
                    Document Number
                  </th>

                  <th>
                    Title
                  </th>

                  <th>
                    Customer Document
                  </th>

                  <th>
                    Project
                  </th>

                  <th>
                    Revision
                  </th>

                  <th>
                    Stage
                  </th>

                  <th>
                    Status
                  </th>

                  <th>
                    Responsible Person
                  </th>

                  <th>
                    Updated
                  </th>

                  <th></th>

                </tr>

              </thead>


              <tbody>

                {filteredDocuments.map(
                  (document) => (

                    <DocumentRow
                      key={
                        document.id
                      }
                      document={
                        document
                      }
                      onView={() =>
                        openDocument(
                          document.id
                        )
                      }
                    />

                  )
                )}

              </tbody>

            </table>

          </div>

        )}

      </section>


      {/* ====================================================
          DETAILS LOADING
          ==================================================== */}

      {detailsLoading && (

        <section className="panel document-details-panel">

          <div className="documents-empty">

            <div className="loading-spinner"></div>

            Loading document
            details...

          </div>

        </section>

      )}


      {/* ====================================================
          DOCUMENT DETAILS
          ==================================================== */}

      {selectedDocument &&
        !detailsLoading && (

          <DocumentDetails
            document={
              selectedDocument
            }
            onClose={() =>
              setSelectedDocument(
                null
              )
            }
          />

        )}

    </section>

  );
}


// ============================================================
// DOCUMENT ROW
// ============================================================

function DocumentRow({
  document,
  onView,
}) {

  const status =
    document.revision_status ||
    document.status ||
    document.current_status ||
    "UNKNOWN";

  const stage =
    document.revision_stage ||
    document.stage ||
    "—";

  return (

    <tr>

      {/* DOCUMENT NUMBER */}

      <td>

        <div className="document-number-cell">

          <strong>
            {document.document_number ||
              "—"}
          </strong>

          <span>
            ID #{document.id}
          </span>

        </div>

      </td>


      {/* TITLE */}

      <td>

        <div className="document-title-cell">

          <strong>
            {document.title ||
              "Untitled document"}
          </strong>

        </div>

      </td>


      {/* CUSTOMER DOCUMENT */}

      <td>

        <span className="customer-document-number">

          {document.customer_document_number ||
            "—"}

        </span>

      </td>


      {/* PROJECT */}

      <td>

        <span className="project-badge">

          {document.project_id ??
            "—"}

        </span>

      </td>


      {/* REVISION */}

      <td>

        <span className="revision-badge">

          {document.current_revision_code ||
            document.currentRevision?.revision_code ||
            "—"}

        </span>

      </td>


      {/* STAGE */}

      <td>

        <StageBadge
          stage={stage}
        />

      </td>


      {/* STATUS */}

      <td>

        <DocumentStatus
          status={status}
        />

      </td>

      {/* RESPONSIBLE PERSON */}
      <td>
        <span className="responsible-person-cell">
          {document.active_responsible_person || document.responsible_person || "Unassigned"}
        </span>
      </td>

      {/* UPDATED */}

      <td>

        <span className="updated-date">

          {formatDate(
            document.updated_at
          )}

        </span>

      </td>


      {/* VIEW */}

      <td>

        <button
          className="view-button"
          onClick={onView}
        >
          View →
        </button>

      </td>

    </tr>

  );
}


// ============================================================
// DOCUMENT DETAILS
// ============================================================

function DocumentDetails({
  document,
  onClose,
}) {

  // ==========================================================
  // REVISION HISTORY
  // ==========================================================

  const [
    revisions,
    setRevisions,
  ] = useState([]);

  const [
    loadingRevisions,
    setLoadingRevisions,
  ] = useState(true);


  // ==========================================================
  // CURRENT REVISION
  // ==========================================================

  const [
    currentRevision,
    setCurrentRevision,
  ] = useState(null);

  const [
    loadingCurrentRevision,
    setLoadingCurrentRevision,
  ] = useState(true);


  // ==========================================================
  // LOAD REVISION HISTORY
  // ==========================================================

  useEffect(() => {

    async function loadRevisions() {

      try {

        setLoadingRevisions(
          true
        );

        /*
         * REAL BACKEND ROUTE:
         *
         * GET /api/revisions/:documentId
         */

        const response =
          await api.get(
            `/revisions/${document.id}`
          );

        const payload =
          response.data;

        const rows =
          Array.isArray(
            payload
          )
            ? payload
            : payload?.revisions ||
              payload?.data ||
              [];

        setRevisions(
          rows
        );

      } catch (error) {

        console.error(
          "LOAD REVISION HISTORY ERROR:",
          error
        );

        setRevisions([]);

      } finally {

        setLoadingRevisions(
          false
        );

      }

    }


    if (document?.id) {

      loadRevisions();

    }

  }, [document]);


  // ==========================================================
  // LOAD CURRENT REVISION
  // ==========================================================

  useEffect(() => {

    async function loadCurrentRevision() {

      try {

        setLoadingCurrentRevision(
          true
        );

        /*
         * REAL BACKEND ROUTE:
         *
         * GET /api/documents/:id/current-revision
         */

        const response =
          await api.get(
            `/documents/${document.id}/current-revision`
          );

        const payload =
          response.data;

        const revision =
          payload?.revision ||
          payload?.current_revision ||
          payload?.data ||
          payload;

        setCurrentRevision(
          revision
        );

      } catch (error) {

        console.error(
          "LOAD CURRENT REVISION ERROR:",
          error
        );

        /*
         * If the endpoint doesn't return
         * a current revision, fall back
         * to what came with the document.
         */

        setCurrentRevision(
          null
        );

      } finally {

        setLoadingCurrentRevision(
          false
        );

      }

    }


    if (document?.id) {

      loadCurrentRevision();

    }

  }, [document]);


  // ==========================================================
  // CURRENT REVISION CODE
  // ==========================================================

  const currentRevisionCode =
    currentRevision?.revision_code ||
    document?.current_revision_code ||
    "—";


  // ==========================================================
  // CURRENT REVISION STATUS
  // ==========================================================

  const currentRevisionStatus =
    currentRevision?.status ||
    document?.revision_status ||
    document?.status ||
    "—";


  // ==========================================================
  // CURRENT REVISION STAGE
  // ==========================================================

  const currentRevisionStage =
    currentRevision?.revision_stage ||
    currentRevision?.stage ||
    document?.revision_stage ||
    document?.stage ||
    "—";


  // ==========================================================
  // RENDER
  // ==========================================================

  return (

    <section className="panel document-details-panel">

      {/* ====================================================
          HEADER
          ==================================================== */}

      <div className="document-details-header">

        <div>

          <p className="eyebrow">
            DOCUMENT #{document.id}
          </p>

          <h3>
            {document.document_number ||
              "Document"}
          </h3>

          <p>
            {document.title ||
              "Untitled document"}
          </p>

        </div>

        <button
          className="close-button"
          onClick={onClose}
        >
          Close
        </button>

      </div>


      {/* ====================================================
          DOCUMENT METADATA
          ==================================================== */}

      <div className="document-details-grid">

        <DetailItem
          label="Document Number"
          value={
            document.document_number ||
            "—"
          }
        />

        <DetailItem
          label="Customer Document"
          value={
            document.customer_document_number ||
            "—"
          }
        />

        <DetailItem
          label="Project"
          value={
            document.project_id ??
            "—"
          }
        />

        <DetailItem
          label="Current Revision"
          value={
            loadingCurrentRevision
              ? "Loading..."
              : currentRevisionCode
          }
        />

        <DetailItem
          label="Stage"
          value={
            loadingCurrentRevision
              ? "Loading..."
              : currentRevisionStage
          }
        />

        <DetailItem
          label="Status"
          value={
            loadingCurrentRevision
              ? "Loading..."
              : currentRevisionStatus
          }
        />

      </div>

      <DocumentResponsibilityPanel document={document} />


      {/* ====================================================
          CURRENT REVISION CARD
          ==================================================== */}

      <div className="current-revision-section">

        <div className="section-heading">

          <div>

            <h4>
              Current Revision
            </h4>

            <p>
              Current controlled
              revision of this
              document.
            </p>

          </div>

        </div>


        {loadingCurrentRevision ? (

          <div className="revision-loading">

            <div className="loading-spinner"></div>

            Loading current
            revision...

          </div>

        ) : (

          <div className="current-revision-card">

            <div className="current-revision-code">

              <span>
                REV
              </span>

              <strong>
                {
                  currentRevisionCode
                }
              </strong>

            </div>


            <div className="current-revision-info">

              <div>

                <label>
                  Stage
                </label>

                <strong>
                  {formatStatus(
                    currentRevisionStage
                  )}
                </strong>

              </div>


              <div>

                <label>
                  Status
                </label>

                <DocumentStatus
                  status={
                    currentRevisionStatus
                  }
                />

              </div>


              <div>

                <label>
                  Revision Date
                </label>

                <strong>
                  {formatDate(
                    currentRevision?.revision_date
                  )}
                </strong>

              </div>


              <div>

                <label>
                  Issue Purpose
                </label>

                <strong>
                  {currentRevision?.issue_purpose ||
                    "—"}
                </strong>

              </div>

            </div>

          </div>

        )}

      </div>


      {/* ====================================================
          REVISION HISTORY
          ==================================================== */}

      <div className="revision-history-section">

        <div className="section-heading">

          <div>

            <h4>
              Revision History
            </h4>

            <p>
              Complete revision trail
              for this document.
            </p>

          </div>

          <span className="document-count">

            {revisions.length}{" "}
            revisions

          </span>

        </div>


        {loadingRevisions ? (

          <div className="revision-loading">

            <div className="loading-spinner"></div>

            Loading revision
            history...

          </div>

        ) : revisions.length ===
          0 ? (

          <div className="revision-empty">

            <strong>
              No revision history
              found.
            </strong>

            <span>
              This document does not
              currently have revision
              records returned by the
              backend.
            </span>

          </div>

        ) : (

          <div className="revision-list">

            {revisions.map(
              (revision) => (

                <RevisionRow
                  key={
                    revision.id
                  }
                  revision={
                    revision
                  }
                />

              )
            )}

          </div>

        )}

      </div>

    </section>

  );
}



// ============================================================
// DOCUMENT RESPONSIBILITY / 14-DAY CYCLE
// ============================================================
function DocumentResponsibilityPanel({ document }) {
  const [users, setUsers] = useState([]);
  const [selectedUser, setSelectedUser] = useState("");
  const [assignment, setAssignment] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function load() {
    try {
      const [usersResponse, assignmentResponse] = await Promise.all([
        api.get(`/documents/${document.id}/assignees`),
        api.get(`/documents/${document.id}/responsibility`),
      ]);
      setUsers(Array.isArray(usersResponse.data) ? usersResponse.data : []);
      const current = assignmentResponse.data?.assignment || null;
      setAssignment(current);
      setSelectedUser(current?.responsible_user_id ? String(current.responsible_user_id) : "");
    } catch (error) {
      // The panel remains usable for admins; the API will report permission errors on save.
      console.warn("Unable to load responsibility details", error);
    }
  }

  useEffect(() => { load(); }, [document.id]);

  async function saveAssignment() {
    if (!selectedUser) { setMessage("Select a responsible person first."); return; }
    try {
      setBusy(true); setMessage("");
      const response = await api.put(`/documents/${document.id}/responsibility`, {
        responsible_user_id: Number(selectedUser),
      });
      setAssignment(response.data.assignment);
      setMessage("Responsible person assigned. The 14-day cycle has started.");
    } catch (error) {
      setMessage(error.response?.data?.message || "Unable to assign responsible person.");
    } finally { setBusy(false); }
  }

  const assignedAt = assignment?.assigned_at ? new Date(assignment.assigned_at) : null;
  const reminderAt = assignedAt ? new Date(assignedAt.getTime() + 12 * 86400000) : null;
  const dueAt = assignedAt ? new Date(assignedAt.getTime() + 13 * 86400000) : null;
  const dateLabel = (date) => date ? date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";

  return (
    <div className="current-revision-section responsibility-section">
      <div className="section-heading">
        <div><h4>Responsible Person & Submission Cycle</h4>
          <p>Assignment starts a 14-calendar-day submission cycle.</p></div>
      </div>
      <div className="responsibility-controls">
        <select value={selectedUser} onChange={(event) => setSelectedUser(event.target.value)} disabled={!users.length}>
          <option value="">Select project member</option>
          {users.map((user) => <option key={user.id} value={user.id}>{user.name} ({user.email})</option>)}
        </select>
        <button className="upload-button" onClick={saveAssignment} disabled={busy || !selectedUser}>
          {busy ? "Saving..." : assignment ? "Reassign & Restart Cycle" : "Assign Responsible Person"}
        </button>
      </div>
      {assignment && (
        <div className="document-details-grid responsibility-dates">
          <DetailItem label="Assigned To" value={assignment.responsible_name || assignment.responsible_email || "—"} />
          <DetailItem label="Assignment Date" value={dateLabel(assignedAt)} />
          <DetailItem label="Day-13 Reminder" value={dateLabel(reminderAt)} />
          <DetailItem label="Day-14 Deadline" value={dateLabel(dueAt)} />
          <DetailItem label="Reminder Sent" value={assignment.reminder_sent_at ? dateLabel(new Date(assignment.reminder_sent_at)) : "Not sent"} />
        </div>
      )}
      {message && <p className="responsibility-message">{message}</p>}
      {!users.length && <p className="responsibility-message">No active project members were returned. Check project membership and your access permissions.</p>}
    </div>
  );
}

// ============================================================
// REVISION ROW
// ============================================================

function RevisionRow({
  revision,
}) {

  const status =
    revision.status ||
    "UNKNOWN";

  const stage =
    revision.revision_stage ||
    revision.stage ||
    "—";

  const isCurrent =
    Boolean(
      revision.is_current
    );


  return (

    <div
      className={`revision-row ${
        isCurrent
          ? "current-revision"
          : ""
      }`}
    >

      {/* REVISION CODE */}

      <div className="revision-code-large">

        {revision.revision_code ||
          revision.revision ||
          "—"}

      </div>


      {/* REVISION INFORMATION */}

      <div className="revision-main">

        <strong>

          {formatStatus(
            stage
          )}

        </strong>

        <span>

          {revision.issue_purpose ||
            revision.reason_for_issue ||
            "No issue purpose specified"}

        </span>

      </div>


      {/* STATUS */}

      <div className="revision-status-column">

        <DocumentStatus
          status={
            status
          }
        />

        {isCurrent && (

          <span className="current-label">
            CURRENT
          </span>

        )}

      </div>


      {/* DATE */}

      <div className="revision-date">

        {formatDate(
          revision.revision_date ||
            revision.created_at
        )}

      </div>

    </div>

  );
}


// ============================================================
// DOCUMENT METRIC
// ============================================================

function DocumentMetric({
  label,
  value,
  icon,
}) {

  return (

    <div className="document-metric">

      <div className="document-metric-icon">

        {icon}

      </div>

      <div>

        <span>
          {label}
        </span>

        <strong>
          {value}
        </strong>

      </div>

    </div>

  );
}


// ============================================================
// DETAIL ITEM
// ============================================================

function DetailItem({
  label,
  value,
}) {

  return (

    <div className="detail-item">

      <label>
        {label}
      </label>

      <strong>
        {value}
      </strong>

    </div>

  );
}


// ============================================================
// DOCUMENT STATUS
// ============================================================

function DocumentStatus({
  status,
}) {

  const normalized =
    String(
      status ||
        "UNKNOWN"
    ).toUpperCase();

  let className =
    "status-badge neutral";


  if (
    normalized ===
      "APPROVED" ||
    normalized ===
      "COMPLETED"
  ) {

    className =
      "status-badge success";

  }


  if (
    normalized ===
      "REVIEW" ||
    normalized ===
      "IN_PROGRESS" ||
    normalized ===
      "IN PROGRESS" ||
    normalized ===
      "PENDING"
  ) {

    className =
      "status-badge warning";

  }


  if (
    normalized ===
      "REJECTED" ||
    normalized ===
      "FAILED"
  ) {

    className =
      "status-badge danger";

  }


  return (

    <span
      className={
        className
      }
    >

      {formatStatus(
        normalized
      )}

    </span>

  );

}


// ============================================================
// STAGE BADGE
// ============================================================

function StageBadge({
  stage,
}) {

  const normalized =
    String(
      stage ||
        "UNKNOWN"
    ).toUpperCase();

  let className =
    "stage-badge";


  if (
    normalized ===
    "APPROVED"
  ) {

    className +=
      " stage-approved";

  }


  if (
    normalized ===
    "REVIEW"
  ) {

    className +=
      " stage-review";

  }


  return (

    <span
      className={
        className
      }
    >

      {formatStatus(
        normalized
      )}

    </span>

  );

}


// ============================================================
// FORMAT STATUS
// ============================================================

function formatStatus(
  value
) {

  return String(
    value || ""
  )
    .replaceAll(
      "_",
      " "
    )
    .replaceAll(
      "-",
      " "
    )
    .toLowerCase()
    .replace(
      /\b\w/g,
      (letter) =>
        letter.toUpperCase()
    );

}


// ============================================================
// FORMAT DATE
// ============================================================

function formatDate(
  value
) {

  if (!value) {

    return "—";

  }


  const date =
    new Date(value);


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {

    return String(
      value
    );

  }


  return date.toLocaleDateString(
    "en-GB",
    {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }
  );

}