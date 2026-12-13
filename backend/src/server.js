
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");

dotenv.config();

// ============================================================
// DATABASE
// ============================================================

const pool = require("./config/database");

// ============================================================
// CORE ROUTES
// ============================================================

const projectRoutes = require("./routes/projectRoutes");
const documentRoutes = require("./routes/documentRoutes");
const documentResponsibilityRoutes = require("./routes/documentResponsibilityRoutes");

const revisionRoutes = require("./routes/revisionRoutes");
const revisionRuleRoutes = require("./routes/revisionRuleRoutes");

// ============================================================
// TRANSMITTAL ROUTES
// ============================================================

const customerTransmittalRoutes = require(
  "./routes/customerTransmittalRoutes"
);

const customerResponseRoutes = require(
  "./routes/customerResponseRoutes"
);

// ============================================================
// REVISION / WORKFLOW ROUTES
// ============================================================

const revisionVerificationRoutes = require(
  "./routes/revisionVerificationRoutes"
);

const revisionWorkflowRoutes = require(
  "./routes/revisionWorkflowRoutes"
);

const documentApprovalRoutes = require(
  "./routes/documentApprovalRoutes"
);

const signatureRoutes = require(
  "./routes/signatureRoutes"
);

// ============================================================
// AUTHENTICATION / USERS
// ============================================================

const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const profileRoutes = require("./routes/profileRoutes");
const projectMemberRoutes = require("./routes/projectMemberRoutes");

// ============================================================
// COVER PAGE ROUTES
// ============================================================

const coverPageBulkRoutes = require(
  "./routes/coverPageBulkRoutes"
);

const projectCoverPageTemplateRoutes = require(
  "./routes/projectCoverPageTemplateRoutes"
);

const projectCoverPageConfigRoutes = require(
  "./routes/projectCoverPageConfigRoutes"
);

// ============================================================
// DOCUMENT IMPORT
// ============================================================

const documentImportRoutes = require(
  "./routes/documentImportRoutes"
);

// ============================================================
// MDR SOURCE FILE ROUTES
// ============================================================

const mdrFileRoutes = require(
  "./routes/mdrFileRoutes"
);

// ============================================================
// BACKGROUND JOBS
// ============================================================

const {
  startDocumentReminderJob
} = require("./jobs/documentReminderJob");

// ============================================================
// EXPRESS APPLICATION
// ============================================================

const app = express();

app.use(cors());

// Project Manager assistant. Placed BEFORE the global express.json(): the WhatsApp webhook needs the raw body to check Meta's signature.
const projectManagerRoutes = require("./routes/projectManagerRoutes");
app.use("/api/project-manager", express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }), projectManagerRoutes);
app.use(express.json());

// ============================================================
// CORE API ROUTES
// ============================================================

app.use("/api/projects", projectRoutes);

app.use("/api/documents", documentRoutes);

app.use(
  "/api/documents",
  documentResponsibilityRoutes
);

app.use("/api/revisions", revisionRoutes);

app.use("/api/revision-rules", revisionRuleRoutes);

// ============================================================
// CUSTOMER TRANSMITTALS
// ============================================================

app.use(
  "/api/customer-transmittals",
  customerTransmittalRoutes
);

app.use(
  "/api/customer-responses",
  customerResponseRoutes
);

// ============================================================
// REVISION / APPROVAL / SIGNATURE WORKFLOW
// ============================================================

app.use(
  "/api/revision-verification",
  revisionVerificationRoutes
);

app.use(
  "/api/revision-workflow",
  revisionWorkflowRoutes
);

app.use(
  "/api/document-approval",
  documentApprovalRoutes
);

app.use(
  "/api/signatures",
  signatureRoutes
);

// ============================================================
// AUTHENTICATION
// ============================================================

app.use(
  "/api/auth",
  authRoutes
);

// ============================================================
// USERS / PROJECT MEMBERS
// ============================================================

app.use(
  "/api/users",
  userRoutes
);

app.use(
  "/api/project-members",
  projectMemberRoutes
);

app.use(
  "/api/profile",
  profileRoutes
);

// ============================================================
// COVER PAGE MANAGEMENT
// ============================================================

app.use(
  "/api/project-cover-page-templates",
  projectCoverPageTemplateRoutes
);

app.use(
  "/api/project-cover-page-configs",
  projectCoverPageConfigRoutes
);

app.use(
  "/api/cover-pages",
  coverPageBulkRoutes
);

// ============================================================
// DOCUMENT REGISTER IMPORT
// ============================================================

app.use(
  "/api/documents",
  documentImportRoutes
);

// ============================================================
// MDR SOURCE FILE MANAGEMENT
// ============================================================

app.use(
  "/api/mdr-files",
  mdrFileRoutes
);

// ============================================================
// ROOT API
// ============================================================

app.get("/", (req, res) => {
  res.json({
    message: "Document Control System API is running",
    status: "OK"
  });
});

// ============================================================
// DATABASE CONNECTION TEST
// ============================================================

app.get("/api/test-db", async (req, res) => {
  try {
    const result = await pool.query("SELECT NOW()");

    res.json({
      message: "PostgreSQL connection successful",
      time: result.rows[0].now
    });

  } catch (error) {
    console.error(
      "Database connection error:",
      error
    );

    res.status(500).json({
      message: "Database connection failed"
    });
  }
});

// ============================================================
// SERVER STARTUP
// ============================================================

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(
    `Document Control API running on port ${PORT}`
  );

  startDocumentReminderJob();
});
