const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { listMdrFiles, downloadMdrFile, exportLatestStatus } = require("../controllers/mdrFileController");

const router = express.Router();

router.get("/", authMiddleware, listMdrFiles);
router.get("/export", authMiddleware, exportLatestStatus);
router.get("/:id/download", authMiddleware, downloadMdrFile);

module.exports = router;
