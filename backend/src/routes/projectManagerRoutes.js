const express = require("express");
const authMiddleware = require("../middleware/authMiddleware");
const c = require("../controllers/projectManagerController");

const router = express.Router();

// Meta's WhatsApp webhook has no login: it is protected by the verify token + the signature of every call
router.get("/whatsapp/webhook", c.whatsappVerify);
router.post("/whatsapp/webhook", c.whatsappReceive);

router.get("/:projectId/overview", authMiddleware, c.overview);
router.put("/:projectId/settings", authMiddleware, c.saveSettings);
router.post("/:projectId/contacts", authMiddleware, c.addContact);
router.delete("/:projectId/contacts/:id", authMiddleware, c.removeContact);
router.get("/:projectId/conversations/:id/messages", authMiddleware, c.messages);
router.post("/:projectId/incoming", authMiddleware, c.incoming);
router.post("/:projectId/messages/:id/send", authMiddleware, c.sendMessage);
router.post("/:projectId/messages/:id/reject", authMiddleware, c.rejectMessage);
router.post("/:projectId/meetings", authMiddleware, c.proposeMeeting);
router.post("/:projectId/meetings/:id/reply", authMiddleware, c.meetingReply);
router.post("/:projectId/meetings/:id/cancel", authMiddleware, c.cancelMeeting);
router.post("/:projectId/facts", authMiddleware, c.saveFact);
router.post("/:projectId/facts/:id/verify", authMiddleware, c.verifyFact);
router.delete("/:projectId/facts/:id", authMiddleware, c.removeFact);

module.exports = router;
