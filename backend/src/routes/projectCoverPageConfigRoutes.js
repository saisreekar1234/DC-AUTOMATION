const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { getConfig, updateConfig, analyzeConfig, testAi } = require("../controllers/projectCoverPageConfigController");

const router = express.Router();
router.get("/:projectId", authMiddleware, getConfig);
router.put("/:projectId", authMiddleware, updateConfig);
router.post("/:projectId/analyze", authMiddleware, analyzeConfig);
router.post("/:projectId/ai-test", authMiddleware, testAi);

module.exports = router;
