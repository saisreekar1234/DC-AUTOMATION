const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const { bulkCoverPages } = require("../controllers/coverPageBulkController");

const router = express.Router();

router.post("/bulk", authMiddleware, bulkCoverPages);

module.exports = router;