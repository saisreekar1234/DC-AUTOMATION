const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { getConfig, updateConfig, analyzeConfig } = require("../controllers/projectCoverPageConfigController");

const router = express.Router();
router.get("/:projectId", authMiddleware, getConfig);
router.put("/:projectId", authMiddleware, updateConfig);
router.post("/:projectId/analyze", authMiddleware, analyzeConfig);

module.exports = router;
