// Uploaded MDR files: list them and download the original workbook again.
//   GET /api/mdr-files?project_id=..        -> { files: [...] }
//   GET /api/mdr-files/:id/download         -> the original .xlsx / .xlsm / .xls
//
// NOTE: written without backtick (template literal) strings on purpose.

import { useEffect, useState } from "react";

import api from "../api";
import { readApiError } from "./CoverPageActions";
import "./cover-page-actions.css";
import "./mdr-files.css";

function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return Math.round(size / 1024) + " KB";
  return (size / (1024 * 1024)).toFixed(1) + " MB";
}

function statusLabel(status) {
  if (status === "active") return "Current";
  if (status === "superseded") return "Replaced";
  if (status === "archived") return "Archived";
  return String(status || "");
}

// Saves a blob as a file in the browser
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = filename;
  window.document.body.appendChild(link);
  link.click();
  window.document.body.removeChild(link);
  setTimeout(function () {
    URL.revokeObjectURL(url);
  }, 30000);
}

export default function MdrFilesPanel({ projectId = null, onClose }) {
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [downloadingId, setDownloadingId] = useState(null);
  const [exportingProject, setExportingProject] = useState(null);

  useEffect(
    function () {
      let cancelled = false;

      async function load() {
        try {
          setLoading(true);
          setError("");
          const response = await api.get("/mdr-files", {
            params: projectId ? { project_id: projectId } : {},
          });
          if (!cancelled) setFiles((response.data && response.data.files) || []);
        } catch (err) {
          if (!cancelled) setError(await readApiError(err, "Unable to load the MDR files."));
        } finally {
          if (!cancelled) setLoading(false);
        }
      }

      load();
      return function () {
        cancelled = true;
      };
    },
    [projectId]
  );

  async function download(file) {
    try {
      setDownloadingId(file.id);
      setError("");

      const response = await api.get("/mdr-files/" + file.id + "/download", {
        responseType: "blob",
      });

      saveBlob(response.data, file.source_filename || "MDR-" + file.id + ".xlsx");
    } catch (err) {
      setError(await readApiError(err, "Unable to download this MDR file."));
    } finally {
      setDownloadingId(null);
    }
  }

  // the project's register as Excel with the LATEST status of every document
  async function exportLatest(file) {
    try {
      setExportingProject(file.project_id);
      setError("");

      const response = await api.get("/mdr-files/export", {
        params: { project_id: file.project_id },
        responseType: "blob",
      });

      const disposition = (response.headers && response.headers["content-disposition"]) || "";
      const match = /filename="?([^";]+)"?/i.exec(disposition);
      saveBlob(response.data, match ? match[1] : "MDR-latest-status-" + file.project_id + ".xlsx");
    } catch (err) {
      setError(await readApiError(err, "Unable to create the Excel file."));
    } finally {
      setExportingProject(null);
    }
  }

  return (
    <div className="cpa-backdrop" onClick={onClose}>
      <div
        className="cpa-panel mdr-panel"
        onClick={function (event) {
          event.stopPropagation();
        }}
      >
        <div className="cpa-header">
          <div>
            <h3>MDR Files</h3>
            <p>Download the uploaded MDR as it was, or the register with the latest status of every document.</p>
          </div>
          <button className="cpa-close" onClick={onClose} title="Close">
            ×
          </button>
        </div>

        {error && <div className="cpa-error">{error}</div>}

        {loading ? (
          <p className="mdr-empty">Loading MDR files...</p>
        ) : files.length === 0 ? (
          <p className="mdr-empty">No MDR file has been imported yet.</p>
        ) : (
          <div className="mdr-list">
            {files.map(function (file) {
              return (
                <div className="mdr-row" key={file.id}>
                  <div className="mdr-info">
                    <strong title={file.source_filename || ""}>
                      {file.source_filename || file.batch_name || "MDR #" + file.id}
                    </strong>
                    <span>
                      {(file.project_code || "Project " + file.project_id) +
                        " · " + formatDateTime(file.created_at) +
                        (file.uploaded_by ? " · " + file.uploaded_by : "")}
                    </span>
                    <span>
                      {file.total_rows + " rows" +
                        (file.worksheet_name ? " · sheet " + file.worksheet_name : "") +
                        (file.has_file && formatSize(file.source_file_size)
                          ? " · " + formatSize(file.source_file_size)
                          : "")}
                    </span>
                  </div>

                  <span className={"mdr-badge mdr-badge-" + file.status}>{statusLabel(file.status)}</span>

                  <div className="mdr-actions">
                    {file.has_file ? (
                      <button
                        className="cpa-link-button"
                        onClick={function () {
                          download(file);
                        }}
                        disabled={downloadingId === file.id}
                        title="The Excel file exactly as it was uploaded"
                      >
                        {downloadingId === file.id ? "Downloading..." : "Original file"}
                      </button>
                    ) : (
                      <span className="mdr-nofile" title="Imported before file storage was added. Upload it again to make it downloadable.">
                        Original not kept
                      </span>
                    )}

                    {file.status === "active" && (
                      <button
                        className="cpa-link-button"
                        onClick={function () {
                          exportLatest(file);
                        }}
                        disabled={exportingProject === file.project_id}
                        title="The register with the latest revision, status, responsible person and customer transmittal of every document"
                      >
                        {exportingProject === file.project_id ? "Creating..." : "Latest status (Excel)"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="cpa-footer">
          <button className="cpa-link-button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
