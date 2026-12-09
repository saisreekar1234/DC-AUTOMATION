// Cover page actions for the Documents screen.
// NOTE: written without backtick (template literal) strings on purpose, so it
// survives copy/paste from chat apps.

import { useEffect, useState } from "react";
import api from "../api";
import { useAuth } from "../context/AuthContext";
import "./cover-page-actions.css";

// ------------------------------------------------------------------
// Shared helpers
// ------------------------------------------------------------------

// When the server answers with an error while we asked for a PDF (blob), the JSON
// message is inside the blob. Without this the screen only shows a generic text.
export async function readApiError(err, fallback) {
  const data = err && err.response && err.response.data;

  try {
    if (data && typeof Blob !== "undefined" && data instanceof Blob) {
      const text = await data.text();
      try {
        const json = JSON.parse(text);
        if (json && json.message) {
          // the bulk endpoint lists the reason per document in "failures"
          const reasons = Array.isArray(json.failures)
            ? json.failures.map(function (item) { return item && item.error; }).filter(Boolean)
            : [];
          return reasons.length ? json.message + ": " + reasons.join("; ") : json.message;
        }
      } catch (ignore) {
        // not JSON
      }
      if (text) return text.slice(0, 300);
    } else if (data && data.message) {
      return data.message;
    }
  } catch (ignore) {
    // fall through to the generic message
  }

  return (err && err.message) || fallback;
}

function isPdfResponse(response) {
  const type = (response.headers && response.headers["content-type"]) || "";
  return type.indexOf("pdf") !== -1;
}

function downloadBlobUrl(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function showPdf(url, filename) {
  const win = window.open(url, "_blank");
  if (!win) downloadBlobUrl(url, filename); // pop-up blocked -> download instead
}

function filenameFromResponse(response, fallback) {
  const header = (response.headers && response.headers["content-disposition"]) || "";
  const match = /filename="?([^";]+)"?/i.exec(header);
  return match ? match[1] : fallback;
}

function useCanLevelUp() {
  const auth = useAuth();
  const role = String((auth && auth.user && auth.user.role) || "").toLowerCase();
  return role === "admin" || role.indexOf("controller") !== -1;
}

// ------------------------------------------------------------------
// One document: "Cover" button for a table row or the details panel
// ------------------------------------------------------------------

export function GenerateCoverPageButton({ documentId, label, className }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function generate() {
    try {
      setBusy(true);
      setError("");

      const response = await api.get("/documents/" + documentId + "/cover-page", {
        responseType: "blob",
      });

      if (!isPdfResponse(response)) {
        throw new Error("The server did not return a PDF.");
      }

      const url = URL.createObjectURL(new Blob([response.data], { type: "application/pdf" }));
      showPdf(url, filenameFromResponse(response, "cover-page.pdf"));
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 60000);
    } catch (err) {
      setError(await readApiError(err, "Unable to generate the cover page."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="cpa-inline">
      <button
        type="button"
        className={className || "cpa-link-button"}
        onClick={generate}
        disabled={busy}
        title="Generate the cover page PDF for this document"
      >
        {busy ? "Generating..." : label || "Cover"}
      </button>
      {error && (
        <span className="cpa-inline-error" title={error}>
          {error}
        </span>
      )}
    </span>
  );
}

// ------------------------------------------------------------------
// Many documents: one merged PDF, optionally raising the revision first
// ------------------------------------------------------------------

const PURPOSE_SUGGESTIONS = [
  "ISSUED FOR REVIEW (ICR)",
  "ISSUED FOR COMPANY APPROVAL (IFA)",
  "ISSUED FOR INFORMATION (IFI)",
  "ISSUED FOR CONSTRUCTION (IFC)",
];

function today() {
  return new Date().toISOString().slice(0, 10);
}

export function BulkCoverPagePanel({ documents, selectedIds, onClose, onDone }) {
  const canLevelUp = useCanLevelUp();

  const [levelUp, setLevelUp] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [reason, setReason] = useState("");
  const [revisionDate, setRevisionDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const selected = (documents || []).filter(function (doc) {
    return selectedIds.indexOf(doc.id) !== -1;
  });

  useEffect(
    function () {
      return function () {
        if (result && result.url) URL.revokeObjectURL(result.url);
      };
    },
    [result]
  );

  function numberOf(documentId) {
    const doc = (documents || []).find(function (item) {
      return Number(item.id) === Number(documentId);
    });
    return doc ? doc.document_number : "#" + documentId;
  }

  async function generate() {
    if (!selected.length) {
      setError("Select at least one document.");
      return;
    }

    if (levelUp) {
      if (!purpose.trim()) {
        setError("Enter the issue purpose for the new revision.");
        return;
      }
      const ok = window.confirm(
        "This creates the NEXT revision for " + selected.length +
          " document(s) and cannot be undone here. Continue?"
      );
      if (!ok) return;
    }

    try {
      setBusy(true);
      setError("");
      if (result && result.url) URL.revokeObjectURL(result.url);
      setResult(null);

      const body = { document_ids: selected.map(function (doc) { return doc.id; }) };
      if (levelUp) {
        body.level_up = {
          issue_purpose: purpose.trim(),
          reason_for_issue: reason.trim() || null,
          revision_date: revisionDate || today(),
        };
      }

      const response = await api.post("/cover-pages/bulk", body, { responseType: "blob" });

      if (!isPdfResponse(response)) {
        throw new Error("The server did not return a PDF.");
      }

      let failures = [];
      try {
        const raw = response.headers["x-cover-failures"];
        if (raw) failures = JSON.parse(decodeURIComponent(raw));
      } catch (ignore) {
        failures = [];
      }

      const count = Number(response.headers["x-cover-count"]) || 0;
      const url = URL.createObjectURL(new Blob([response.data], { type: "application/pdf" }));

      setResult({
        url: url,
        count: count,
        failures: failures,
        filename: filenameFromResponse(response, "cover-pages.pdf"),
      });

      if (levelUp && onDone) onDone();
    } catch (err) {
      setError(await readApiError(err, "Unable to generate the cover pages."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cpa-backdrop" role="dialog" aria-modal="true">
      <div className="cpa-panel">
        <div className="cpa-header">
          <div>
            <h3>Generate cover pages</h3>
            <p>{selected.length} document(s) selected. One PDF with every cover is created.</p>
          </div>
          <button type="button" className="cpa-close" onClick={onClose} aria-label="Close">
            x
          </button>
        </div>

        <div className="cpa-list">
          {selected.slice(0, 8).map(function (doc) {
            return (
              <div key={doc.id} className="cpa-list-row">
                <strong>{doc.document_number}</strong>
                <span>{doc.title}</span>
                <em>{doc.current_revision_code ? "Rev " + doc.current_revision_code : "no revision"}</em>
              </div>
            );
          })}
          {selected.length > 8 && <div className="cpa-more">+ {selected.length - 8} more</div>}
        </div>

        {canLevelUp ? (
          <div className="cpa-levelup">
            <label className="cpa-check">
              <input
                type="checkbox"
                checked={levelUp}
                onChange={function (event) {
                  setLevelUp(event.target.checked);
                }}
              />
              <span>Raise every selected document to its next revision first (A to B, B to C ...)</span>
            </label>

            {levelUp && (
              <div className="cpa-fields">
                <label>
                  Issue purpose *
                  <input
                    type="text"
                    list="cpa-purposes"
                    value={purpose}
                    onChange={function (event) {
                      setPurpose(event.target.value);
                    }}
                    placeholder="e.g. ISSUED FOR COMPANY APPROVAL (IFA)"
                  />
                  <datalist id="cpa-purposes">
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
                    onChange={function (event) {
                      setRevisionDate(event.target.value);
                    }}
                  />
                </label>

                <label className="cpa-wide">
                  Reason for issue (optional)
                  <input
                    type="text"
                    value={reason}
                    onChange={function (event) {
                      setReason(event.target.value);
                    }}
                  />
                </label>

                <p className="cpa-note">
                  A document whose revision cannot be raised is skipped. It is listed below and no
                  cover page is printed for it.
                </p>
              </div>
            )}
          </div>
        ) : (
          <p className="cpa-note">
            Revisions can be raised by administrators and document controllers. You can still
            generate cover pages.
          </p>
        )}

        {error && <div className="cpa-error">{error}</div>}

        {result && (
          <div className="cpa-result">
            <strong>
              {result.count} cover page(s) generated{levelUp ? " after raising the revision" : ""}.
            </strong>

            <div className="cpa-result-actions">
              <button type="button" className="cpa-primary" onClick={function () { showPdf(result.url, result.filename); }}>
                Open PDF
              </button>
              <button type="button" className="cpa-secondary" onClick={function () { downloadBlobUrl(result.url, result.filename); }}>
                Download
              </button>
            </div>

            {result.failures.length > 0 && (
              <div className="cpa-failures">
                <strong>{result.failures.length} document(s) skipped</strong>
                <ul>
                  {result.failures.map(function (item, index) {
                    return (
                      <li key={String(item.document_id) + "-" + index}>
                        <b>{numberOf(item.document_id)}</b>: {item.error}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="cpa-footer">
          <button type="button" className="cpa-secondary" onClick={onClose}>
            Close
          </button>
          <button type="button" className="cpa-primary" onClick={generate} disabled={busy || !selected.length}>
            {busy ? "Working..." : levelUp ? "Raise revision and generate" : "Generate cover pages"}
          </button>
        </div>
      </div>
    </div>
  );
}
