// Template analysis panel for the Project Cover Page screen.
// Shows what the reader understood on the uploaded cover page and whether the AI was used.
//   POST /api/project-cover-page-configs/:projectId/analyze   { document_id?, save, total_pages_extra?, ai }
//   POST /api/project-cover-page-configs/:projectId/ai-test
//
// NOTE: written without backtick (template literal) strings on purpose.

import { useEffect, useState } from "react";

import api from "../api";
import "./cover-page-analysis.css";

function errorText(err, fallback) {
  return (err && err.response && err.response.data && (err.response.data.message || err.response.data.error)) || fallback;
}

function AiStatus({ ai }) {
  if (!ai) {
    return <div className="cpap-ai cpap-ai-grey"><strong>AI: no information</strong><span>This result has no AI status. Update the backend files, then analyse again.</span></div>;
  }
  if (ai.reason === "USED") {
    return (
      <div className="cpap-ai cpap-ai-green">
        <strong>AI was used</strong>
        <span>It was asked about {ai.unresolved} label(s) the built-in reader did not recognise: {ai.applied.length} applied, {ai.skipped.length} left unchanged.</span>
        {ai.applied.map(function (a, i) { return <div key={i} className="cpap-line">✓ {a.label} → {a.source} ({Math.round(a.confidence * 100)}% sure)</div>; })}
        {ai.skipped.map(function (a, i) { return <div key={i} className="cpap-line cpap-muted">– {a.label}: {a.reason}</div>; })}
      </div>
    );
  }
  if (ai.reason === "NOTHING_TO_RESOLVE") {
    return (
      <div className="cpap-ai cpap-ai-blue">
        <strong>AI was not needed for this template</strong>
        <span>Every label was understood by the built-in reader. The AI is only asked about labels the reader does not recognise.</span>
      </div>
    );
  }
  if (ai.reason === "NO_API_KEY") {
    return <div className="cpap-ai cpap-ai-amber"><strong>AI is not active</strong><span>ANTHROPIC_API_KEY is not set for the backend (or the backend was not restarted after adding it). Use "Test AI connection".</span></div>;
  }
  if (ai.reason === "SWITCHED_OFF") {
    return <div className="cpap-ai cpap-ai-grey"><strong>AI is switched off</strong><span>COVER_PAGE_AI=false is set in the backend.</span></div>;
  }
  return <div className="cpap-ai cpap-ai-red"><strong>The AI step failed</strong><span>{ai.error || "Unknown error"}. The built-in reader result is used.</span></div>;
}

function List({ title, items, render, open }) {
  if (!items || !items.length) return null;
  return (
    <details className="cpap-details" open={open}>
      <summary>{title} ({items.length})</summary>
      <div className="cpap-list">{items.map(function (item, i) { return <div key={i} className="cpap-line">{render(item)}</div>; })}</div>
    </details>
  );
}

export default function CoverPageAnalysisPanel({ project, initialAnalysis }) {
  const [result, setResult] = useState(initialAnalysis ? { saved: initialAnalysis.saved, report: initialAnalysis.report, config: null, from: "upload" } : null);
  const [documents, setDocuments] = useState([]);
  const [documentId, setDocumentId] = useState("");
  const [save, setSave] = useState(false);
  const [extraPages, setExtraPages] = useState("");
  const [defaultPurpose, setDefaultPurpose] = useState("");
  const [running, setRunning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState(null);
  const [error, setError] = useState("");

  useEffect(function () {
    if (initialAnalysis) setResult({ saved: initialAnalysis.saved, report: initialAnalysis.report, config: null, from: "upload" });
  }, [initialAnalysis]);

  useEffect(function () {
    let cancelled = false;
    api.get("/documents", { params: { project_id: project.id } })
      .then(function (response) {
        const payload = response.data;
        const list = Array.isArray(payload) ? payload : (payload && (payload.documents || payload.data || payload.rows)) || [];
        if (!cancelled) setDocuments(list.slice(0, 300));
      })
      .catch(function () { /* the sample document is optional */ });
    return function () { cancelled = true; };
  }, [project.id]);

  const base = "/project-cover-page-configs/" + project.id;

  async function analyse() {
    try {
      setRunning(true);
      setError("");
      const body = { save: save, ai: true };
      if (documentId) body.document_id = Number(documentId);
      if (Number(extraPages) > 0) body.total_pages_extra = Number(extraPages);
      if (defaultPurpose.trim()) body.default_purpose = defaultPurpose.trim();
      const response = await api.post(base + "/analyze", body);
      setResult({ saved: response.data.saved, report: response.data.report, config: response.data.config, from: "analyse" });
    } catch (err) {
      setError(errorText(err, "Unable to analyse the template."));
    } finally {
      setRunning(false);
    }
  }

  async function testAi() {
    try {
      setTesting(true);
      setTest(null);
      const response = await api.post(base + "/ai-test");
      setTest(response.data);
    } catch (err) {
      setTest({ ok: false, error: errorText(err, "The test could not run.") });
    } finally {
      setTesting(false);
    }
  }

  const report = result && result.report;
  const tables = result && result.config ? result.config.table_mappings || [] : null;

  return (
    <section className="cpap-panel">
      <div className="cpap-head">
        <div>
          <h5>Template analysis</h5>
          <p>What the system understood on this cover page, and whether the AI helped.</p>
        </div>
        <button type="button" className="cpap-ghost" onClick={testAi} disabled={testing}>{testing ? "Testing..." : "Test AI connection"}</button>
      </div>

      {test && (
        <div className={test.ok ? "cpap-ai cpap-ai-green" : "cpap-ai cpap-ai-red"}>
          <strong>{test.ok ? "AI connection works" : "AI connection failed"}</strong>
          <span>{test.ok ? "Model: " + test.model : test.error}</span>
        </div>
      )}

      <div className="cpap-controls">
        <label>Sample document (optional)
          <select value={documentId} onChange={function (e) { setDocumentId(e.target.value); }}>
            <option value="">None</option>
            {documents.map(function (d) { return <option key={d.id} value={d.id}>{d.document_number}{d.title ? " - " + String(d.title).slice(0, 40) : ""}</option>; })}
          </select>
        </label>
        <label>Pages added after the cover
          <input type="number" min="0" placeholder="0" value={extraPages} onChange={function (e) { setExtraPages(e.target.value); }} />
        </label>
        <label>Purpose for revisions without one
          <input type="text" list="cpap-purposes" placeholder="e.g. ISSUED FOR REVIEW (IFR)" value={defaultPurpose} onChange={function (e) { setDefaultPurpose(e.target.value); }} />
          <datalist id="cpap-purposes">
            <option value="ISSUED FOR REVIEW (IFR)" />
            <option value="ISSUED FOR COMPANY APPROVAL (IFA)" />
            <option value="ISSUED FOR INFORMATION (IFI)" />
            <option value="ISSUED FOR CONSTRUCTION (IFC)" />
            <option value="ISSUED FOR USE (IFU)" />
          </datalist>
        </label>
        <label className="cpap-check"><input type="checkbox" checked={save} onChange={function (e) { setSave(e.target.checked); }} /> Save as the project layout</label>
        <button type="button" className="cpap-primary" onClick={analyse} disabled={running}>{running ? "Analysing..." : "Analyse template"}</button>
      </div>
      <p className="cpap-hint">Imported revisions have no recorded purpose (IFR / IFC / IFU ...): the box above fills them in on the cover page. A sample document lets the reader link boxes to the right data by matching the values printed on the template. Without "Save", this is a preview only.</p>

      {error && <div className="cpap-ai cpap-ai-red"><strong>Error</strong><span>{error}</span></div>}

      {report && (
        <div>
          <div className="cpap-result-note">
            {result.from === "upload"
              ? (result.saved ? "Result of the upload: the layout was saved automatically." : "Result of the upload: nothing recognisable was found, no layout saved.")
              : (result.saved ? "Analysis saved as the project layout." : "Preview only - nothing was changed.")}
          </div>

          <AiStatus ai={report.ai} />

          <div className="cpap-counts">
            <div><strong>{report.mapped.length}</strong><span>filled automatically</span></div>
            <div><strong>{(report.custom_fields || []).length}</strong><span>custom fields</span></div>
            <div><strong>{tables ? tables.length : "-"}</strong><span>tables</span></div>
            <div><strong>{report.needs_review.length}</strong><span>need a decision</span></div>
          </div>

          <List title="Filled automatically" items={report.mapped} open={false}
            render={function (m) { return <span>Page {m.page}: <strong>{m.label}</strong> → {m.source} <em className="cpap-muted">({m.how})</em></span>; }} />
          <List title="Custom fields" items={report.custom_fields} open
            render={function (c) {
              return (
                <span>Page {c.page}: <strong>{c.label}</strong> → {c.source}
                  {c.resolved_by === "AI" && <b className="cpap-badge">AI</b>}
                  {c.linked_to_mdr_column && <b className="cpap-badge cpap-badge-blue">linked to MDR column</b>}
                  {c.printed_value && <em className="cpap-muted"> (template shows: {c.printed_value})</em>}
                </span>
              );
            }} />
          {tables && tables.length > 0 && (
            <details className="cpap-details">
              <summary>Tables ({tables.length})</summary>
              <div className="cpap-list">
                {tables.map(function (t, i) {
                  return <div key={i} className="cpap-line">Page {(t.pages || []).join(", ")}: {t.rowSlots.length} rows · {t.columns.map(function (c) { return c.key || c.staticText || "-"; }).join(", ")}</div>;
                })}
              </div>
            </details>
          )}
          <List title="Needs your decision" items={report.needs_review} open
            render={function (n) { return <span>Page {n.page}: <strong>{n.label || n.guess || "table"}</strong> - {n.reason}</span>; }} />
          <List title="Left as printed in the template" items={report.kept_as_printed}
            render={function (k) { return <span>Page {k.page}: {k.label || k.text}{k.value ? " = " + k.value : ""} <em className="cpap-muted">({k.reason})</em></span>; }} />
          <List title="Warnings" items={report.warnings} open render={function (w) { return <span>{w}</span>; }} />
        </div>
      )}
    </section>
  );
}
