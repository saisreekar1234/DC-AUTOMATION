const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { listPlanning, updatePlanning } = require("../controllers/documentPlanningController");

const router = express.Router();

router.get("/", authMiddleware, listPlanning);
router.patch("/:documentId", authMiddleware, updatePlanning);

module.exports = router;
