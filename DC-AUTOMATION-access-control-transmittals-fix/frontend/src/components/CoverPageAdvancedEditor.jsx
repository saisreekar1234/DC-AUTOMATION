// "Advanced (JSON)" section for the Cover Page Designer.
// Lets an administrator view, edit, upload and download the FULL layout, including the
// options the simple field form does not show: pages, clear_regions, wrap, template,
// rowSlots and revision-table columns.
// NOTE: no backtick (template literal) strings on purpose.

import { useState } from "react";
import "./cover-page-actions.css";

const isNum = function (value) {
  return typeof value === "number" && isFinite(value);
};

function pagesOk(pages) {
  return (
    pages === undefined ||
    (Array.isArray(pages) &&
      pages.every(function (p) {
        return p === "all" || (Number.isInteger(p) && p > 0);
      }))
  );
}

// Returns { errors, warnings, value } - errors block "Apply", warnings do not.
export function validateCoverConfig(parsed) {
  const errors = [];
  const warnings = [];

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { errors: ["The JSON must be an object with field_mappings and table_mappings."], warnings: [], value: null };
  }

  const layout = parsed.layout_config === undefined ? {} : parsed.layout_config;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    errors.push("layout_config must be an object.");
  } else if (layout.clear_regions !== undefined) {
    if (!Array.isArray(layout.clear_regions)) {
      errors.push("layout_config.clear_regions must be a list.");
    } else {
      layout.clear_regions.forEach(function (r, i) {
        const label = "clear_regions[" + i + "]";
        if (!r || !isNum(r.x) || !isNum(r.y) || !isNum(r.width) || !isNum(r.height)) {
          errors.push(label + " needs numeric x, y, width and height.");
        }
        if (r && !pagesOk(r.pages)) errors.push(label + ": pages must be numbers like [1,2] or [\"all\"].");
      });
    }
  }

  const fields = parsed.field_mappings === undefined ? [] : parsed.field_mappings;
  if (!Array.isArray(fields)) {
    errors.push("field_mappings must be a list.");
  } else {
    fields.forEach(function (f, i) {
      const label = "field_mappings[" + i + "]";
      if (!f || typeof f !== "object") {
        errors.push(label + " must be an object.");
        return;
      }
      if (f.source === undefined && f.text === undefined && f.template === undefined) {
        errors.push(label + " needs one of: source, text or template.");
      }
      if (!isNum(f.x) || !isNum(f.y)) errors.push(label + " needs numeric x and y.");
      if (!pagesOk(f.pages)) errors.push(label + ": pages must be numbers like [1,2] or [\"all\"].");
      if (f.wrap && !isNum(f.height)) warnings.push(label + ": wrap works best with a numeric height (the text box height).");
    });
  }

  const tables = parsed.table_mappings === undefined ? [] : parsed.table_mappings;
  if (!Array.isArray(tables)) {
    errors.push("table_mappings must be a list.");
  } else {
    tables.forEach(function (t, i) {
      const label = "table_mappings[" + i + "]";
      if (!t || typeof t !== "object") {
        errors.push(label + " must be an object.");
        return;
      }
      if (t.type !== "revision_history") warnings.push(label + ": unknown type \"" + t.type + "\" (only revision_history is drawn).");
      if (!pagesOk(t.pages)) errors.push(label + ": pages must be numbers like [1,2] or [\"all\"].");
      if (t.rowSlots !== undefined) {
        if (!Array.isArray(t.rowSlots)) {
          errors.push(label + ".rowSlots must be a list.");
        } else {
          t.rowSlots.forEach(function (s, j) {
            if (!s || !isNum(s.y) || !isNum(s.height)) errors.push(label + ".rowSlots[" + j + "] needs numeric y and height.");
          });
        }
      }
      if (t.columns !== undefined) {
        if (!Array.isArray(t.columns)) {
          errors.push(label + ".columns must be a list.");
        } else {
          t.columns.forEach(function (c, j) {
            if (!c || typeof c.key !== "string" || !isNum(c.width)) errors.push(label + ".columns[" + j + "] needs a key and a numeric width.");
          });
        }
      }
    });
  }

  const logos = parsed.logo_config === undefined ? [] : parsed.logo_config;
  if (!Array.isArray(logos)) errors.push("logo_config must be a list.");

  return {
    errors: errors,
    warnings: warnings,
    value: errors.length
      ? null
      : {
          layout_config: layout,
          field_mappings: fields,
          table_mappings: tables,
          logo_config: logos,
        },
  };
}

function configToText(config) {
  return JSON.stringify(
    {
      layout_config: (config && config.layout_config) || {},
      field_mappings: (config && config.field_mappings) || [],
      table_mappings: (config && config.table_mappings) || [],
      logo_config: (config && config.logo_config) || [],
    },
    null,
    2
  );
}

const HELP = [
  "layout_config.clear_regions  [{ pages:[1], x, y, width, height }]  covers old values baked into the template",
  "layout_config.strip_annotations  false = keep highlights / form fields of the template",
  "field: source | text | template   (template example: \"Appendix 1 - {document.title}\")",
  "field: pages [1] | [1,2,3,4] | [\"all\"]   x y width height   fontSize fontWeight(bold)   align(left|center|right)",
  "field: wrap true + maxLines + lineHeight   (y = bottom of the box, height = box height)",
  "field: dateFormat DD-MM-YYYY | DD-MMM-YYYY | DD/MM/YYYY      format initials | uppercase",
  "table revision_history: pages, x, bodyFontSize, rowSlots [{ y: bottom edge, height }] oldest first,",
  "   columns [{ key, width, align, format: \"initials\", signature: true }],  order \"newest_first\"",
  "sources: document.*  revision.*  project.*  signatures.*  computed.page_label",
  "Coordinates are PDF points measured from the BOTTOM-LEFT of the page (A4 = 595 x 842).",
].join("\n");

export default function CoverPageAdvancedEditor({ config, setConfig, onNotice, onError }) {
  const [text, setText] = useState(function () {
    return configToText(config);
  });
  const [issues, setIssues] = useState({ errors: [], warnings: [] });

  const fromFile = config && config.config_source === "file";

  let summary = null;
  try {
    const parsed = JSON.parse(text);
    const clear = parsed && parsed.layout_config && parsed.layout_config.clear_regions;
    summary = {
      fields: Array.isArray(parsed.field_mappings) ? parsed.field_mappings.length : 0,
      tables: Array.isArray(parsed.table_mappings) ? parsed.table_mappings.length : 0,
      clear: Array.isArray(clear) ? clear.length : 0,
    };
  } catch (ignore) {
    summary = null;
  }

  function check() {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      setIssues({ errors: ["Invalid JSON: " + err.message], warnings: [] });
      return null;
    }
    const result = validateCoverConfig(parsed);
    setIssues({ errors: result.errors, warnings: result.warnings });
    return result;
  }

  function format() {
    try {
      setText(JSON.stringify(JSON.parse(text), null, 2));
      setIssues({ errors: [], warnings: [] });
    } catch (err) {
      setIssues({ errors: ["Invalid JSON: " + err.message], warnings: [] });
    }
  }

  function apply() {
    const result = check();
    if (!result || !result.value) {
      if (onError) onError("The layout has errors. Fix them and apply again.");
      return;
    }

    setConfig(function (current) {
      return Object.assign({}, current, result.value);
    });

    if (onNotice) onNotice("Layout applied to the designer. Press Save Configuration to store it.");
  }

  function reload() {
    setText(configToText(config));
    setIssues({ errors: [], warnings: [] });
  }

  function download() {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "config.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 5000);
  }

  function upload(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function () {
      setText(String(reader.result || ""));
      setIssues({ errors: [], warnings: [] });
    };
    reader.readAsText(file);
  }

  return (
    <section className="cpa-editor">
      <div>
        <h2>Advanced layout (JSON)</h2>
        <p>
          Full control of every field, page, table and clear area. The same JSON can be saved as
          config.json in the project's template folder.
        </p>
      </div>

      {fromFile && (
        <div className="cpa-banner warn">
          This project's layout comes from <b>{config.config_file || "config.json"}</b> on the server and
          is used for every cover page. Saving here is disabled. Download the JSON, edit it, and replace
          that file in the deployment.
        </div>
      )}

      <div className="cpa-toolbar">
        <button type="button" className="cpa-secondary" onClick={reload}>Load from designer</button>
        <button type="button" className="cpa-secondary" onClick={format}>Format</button>
        <button type="button" className="cpa-secondary" onClick={check}>Check</button>
        <label className="cpa-secondary" style={{ cursor: "pointer" }}>
          Upload config.json
          <input type="file" accept=".json,application/json" onChange={upload} style={{ display: "none" }} />
        </label>
        <button type="button" className="cpa-secondary" onClick={download}>Download config.json</button>
        <button type="button" className="cpa-primary" onClick={apply}>Apply to designer</button>
      </div>

      {summary && (
        <div className="cpa-summary">
          <span>{summary.fields} fields</span>
          <span>{summary.tables} tables</span>
          <span>{summary.clear} clear areas</span>
        </div>
      )}

      {issues.errors.length > 0 && (
        <ul className="cpa-issues errors">
          {issues.errors.map(function (item, index) {
            return <li key={"e" + index}>{item}</li>;
          })}
        </ul>
      )}

      {issues.warnings.length > 0 && (
        <ul className="cpa-issues warnings">
          {issues.warnings.map(function (item, index) {
            return <li key={"w" + index}>{item}</li>;
          })}
        </ul>
      )}

      <textarea
        value={text}
        spellCheck={false}
        onChange={function (event) {
          setText(event.target.value);
        }}
      />

      <details className="cpa-help">
        <summary>Options reference</summary>
        <pre>{HELP}</pre>
      </details>
    </section>
  );
}
