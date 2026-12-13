// Run once from frontend/:   node wire-cover-analysis-frontend.js
// Shows the "Template analysis" panel on the Project Cover Page screen (backup: ProjectCoverPageSettings.jsx.bak).
const fs = require("fs");
const file = "src/components/ProjectCoverPageSettings.jsx";
if (!fs.existsSync(file)) { console.error("Run this from the frontend folder (" + file + " not found)."); process.exit(1); }
let s = fs.readFileSync(file, "utf8");
if (s.indexOf("CoverPageAnalysisPanel") !== -1) { console.log("Already wired - nothing to do."); process.exit(0); }
const nl = s.indexOf("\r\n") !== -1 ? "\r\n" : "\n";

const designerImport = /import CoverPageDesigner from "\.\/CoverPageDesigner";?/;
const stateAnchor = "const [designerOpen, setDesignerOpen] = useState(false);";
const uploadAnchor = "setTemplate(response.data?.template || response.data || null);";
const infoAnchor = '<div className="cover-template-info">';
const missing = [];
if (!designerImport.test(s)) missing.push("the CoverPageDesigner import");
if (s.indexOf(stateAnchor) === -1) missing.push("the designerOpen state line");
if (s.indexOf(uploadAnchor) === -1) missing.push("the setTemplate line in uploadTemplate");
if (s.indexOf(infoAnchor) === -1) missing.push("the cover-template-info block");
if (missing.length) { console.error("ProjectCoverPageSettings.jsx differs from what this script expects (" + missing.join(", ") + "). Add the 4 changes from HOW_TO_USE_THE_AI.md by hand."); process.exit(1); }

s = s.replace(designerImport, function (m) { return m + nl + 'import CoverPageAnalysisPanel from "./CoverPageAnalysisPanel";'; });
s = s.replace(stateAnchor, stateAnchor + nl + "  const [uploadAnalysis, setUploadAnalysis] = useState(null);");
s = s.replace(uploadAnchor, uploadAnchor + nl + "      setUploadAnalysis(response.data?.analysis || null);");
s = s.replace(infoAnchor,
  "{isAdmin && template && <CoverPageAnalysisPanel project={project} initialAnalysis={uploadAnalysis} />}" + nl + nl + "      " + infoAnchor);

fs.writeFileSync(file + ".bak", fs.readFileSync(file));
fs.writeFileSync(file, s);
console.log("ProjectCoverPageSettings.jsx updated (backup: ProjectCoverPageSettings.jsx.bak).");
