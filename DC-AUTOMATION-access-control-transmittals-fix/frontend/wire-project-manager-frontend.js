// Run once from frontend/:   node wire-project-manager-frontend.js
// Adds the "Project Manager" tab after "Project Info" in src/components/Projects.jsx (backup kept as Projects.jsx.bak).
const fs = require("fs");
const file = "src/components/Projects.jsx";
if (!fs.existsSync(file)) { console.error("Run this from the frontend folder (src/components/Projects.jsx not found)."); process.exit(1); }
let s = fs.readFileSync(file, "utf8");
if (s.indexOf("ProjectManagerTab") !== -1) { console.log("Already wired - nothing to do."); process.exit(0); }
const nl = s.indexOf("\r\n") !== -1 ? "\r\n" : "\n";

const importAfter = 'import ProjectTransmittals from "./ProjectTransmittals";';
const buttonAnchor = /(\s*Project Info\s*<\/button>)(\s*<\/nav>)/;
const panelAnchor = '{tab === "overview" && (';
if (s.indexOf(importAfter) === -1 || !buttonAnchor.test(s) || s.indexOf(panelAnchor) === -1) {
  console.error("Projects.jsx looks different from what this script expects. Add the 3 snippets from README.md by hand.");
  process.exit(1);
}

s = s.replace(importAfter, importAfter + nl + 'import ProjectManagerTab from "./ProjectManagerTab";');
s = s.replace(buttonAnchor, function (m, a, b) {
  return a + nl + nl +
    '        <button' + nl +
    '          className={tab === "manager" ? "active" : ""}' + nl +
    '          onClick={() => setTab("manager")}' + nl +
    '        >' + nl +
    '          Project Manager' + nl +
    '        </button>' + b;
});
s = s.replace(panelAnchor,
  '{tab === "manager" && (' + nl +
  '        <div className="workspace-panel">' + nl +
  '          <ProjectManagerTab projectId={project.id} />' + nl +
  '        </div>' + nl +
  '      )}' + nl + nl +
  '      ' + panelAnchor);

fs.writeFileSync(file + ".bak", fs.readFileSync(file));
fs.writeFileSync(file, s);
console.log("Projects.jsx updated (backup: Projects.jsx.bak).");
