// Run once from backend/:   node wire-project-manager-backend.js
// Adds the Project Manager routes to src/server.js (safe to run twice; a backup server.js.bak is kept).
const fs = require("fs");
const file = "src/server.js";
if (!fs.existsSync(file)) { console.error("Run this from the backend folder (src/server.js not found)."); process.exit(1); }
const original = fs.readFileSync(file, "utf8");
if (original.indexOf("project-manager") !== -1) { console.log("Already wired - nothing to do."); process.exit(0); }
const nl = original.indexOf("\r\n") !== -1 ? "\r\n" : "\n";
const anchor = "app.use(express.json());";
if (original.indexOf(anchor) === -1) { console.error('Could not find "' + anchor + '" in server.js. Add the 3 lines from README.md by hand.'); process.exit(1); }
const block = [
  "// Project Manager assistant. Placed BEFORE the global express.json(): the WhatsApp webhook needs the raw body to check Meta's signature.",
  'const projectManagerRoutes = require("./routes/projectManagerRoutes");',
  'app.use("/api/project-manager", express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }), projectManagerRoutes);',
  "",
].join(nl);
fs.writeFileSync(file + ".bak", original);
fs.writeFileSync(file, original.replace(anchor, block + anchor));
console.log("server.js updated (backup: server.js.bak). Restart the backend.");
