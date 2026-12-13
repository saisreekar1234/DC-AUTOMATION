const crypto = require("crypto");
const projectMemberService = require("../services/projectMemberService");
const { service, repo } = require("../services/pm/pmDefault");
const { aiEnabled } = require("../services/pm/pmAi");

function role(req) { return String((req.user && req.user.role) || "").toLowerCase(); }
function isAdmin(req) { return role(req) === "admin"; }
function canManage(req) { return isAdmin(req) || role(req).indexOf("controller") !== -1 || role(req).indexOf("manager") !== -1; }

function fail(res, error, fallback) {
  const status = error.statusCode || 500;
  if (status >= 500) console.error("PROJECT MANAGER ERROR:", error);
  res.status(status).json({ message: error.message || fallback });
}

// every route: logged in + member of the project (admins see all) ; "manage" routes: admin / controller
function guard(manage, handler) {
  return async (req, res) => {
    try {
      const projectId = Number(req.params.projectId);
      if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json({ message: "A valid project id is required" });
      if (!isAdmin(req)) {
        const access = await projectMemberService.hasProjectAccess(projectId, req.user.user_id);
        if (!access) return res.status(403).json({ message: "You do not have access to this project" });
      }
      if (manage && !canManage(req)) return res.status(403).json({ message: "Only administrators and document controllers can do this" });
      await handler(req, res, projectId);
    } catch (error) {
      fail(res, error, "Project Manager request failed");
    }
  };
}

const overview = guard(false, async (req, res, projectId) => {
  const [settings, contacts, conversations, drafts, meetings, facts] = await Promise.all([
    repo.getSettings(projectId), repo.listContacts(projectId), repo.listConversations(projectId), repo.listDrafts(projectId), repo.listMeetings(projectId), repo.listFacts(projectId),
  ]);
  res.json({
    settings, contacts, conversations, drafts, meetings, facts,
    status: {
      ai: aiEnabled(),
      email: Boolean(process.env.SMTP_HOST && (process.env.SMTP_FROM || settings.sender_email)),
      whatsapp: Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID),
      can_manage: canManage(req),
    },
  });
});

const saveSettings = guard(true, async (req, res, projectId) => {
  const b = req.body || {};
  const fields = {};
  if (["APPROVAL", "AUTO_SCHEDULING"].includes(b.autonomy)) fields.autonomy = b.autonomy;
  for (const k of ["company_name", "sender_name", "sender_email", "signature", "timezone", "meeting_link"]) if (typeof b[k] === "string") fields[k] = b[k].trim().slice(0, 500) || null;
  if (fields.company_name === null) delete fields.company_name;
  if (fields.timezone) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: fields.timezone }); } catch (e) { return res.status(400).json({ message: "Unknown time zone: " + fields.timezone }); }
  }
  for (const k of ["work_start_hour", "work_end_hour", "meeting_minutes"]) if (b[k] !== undefined) fields[k] = Number(b[k]);
  if ((fields.work_start_hour !== undefined && !(fields.work_start_hour >= 0 && fields.work_start_hour <= 23)) || (fields.work_end_hour !== undefined && !(fields.work_end_hour >= 1 && fields.work_end_hour <= 24))) {
    return res.status(400).json({ message: "Working hours must be between 0 and 24" });
  }
  if (fields.meeting_minutes !== undefined && !(fields.meeting_minutes >= 15 && fields.meeting_minutes <= 240)) return res.status(400).json({ message: "Meeting length must be 15 to 240 minutes" });
  res.json(await repo.saveSettings(projectId, fields));
});

const addContact = guard(true, async (req, res, projectId) => {
  const b = req.body || {};
  if (!String(b.name || "").trim()) return res.status(400).json({ message: "The contact needs a name" });
  if (!b.email && !b.whatsapp_number) return res.status(400).json({ message: "Give an e-mail address or a WhatsApp number" });
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.email))) return res.status(400).json({ message: "The e-mail address is not valid" });
  res.status(201).json(await repo.createContact(projectId, { name: String(b.name).trim(), email: b.email ? String(b.email).trim() : null, whatsapp_number: b.whatsapp_number, company: b.company, role_title: b.role_title }));
});

const removeContact = guard(true, async (req, res, projectId) => { await repo.deleteContact(projectId, Number(req.params.id)); res.json({ ok: true }); });

const messages = guard(false, async (req, res, projectId) => {
  const conversation = await repo.getConversation(Number(req.params.id));
  if (!conversation || conversation.project_id !== projectId) return res.status(404).json({ message: "Conversation not found" });
  res.json({ conversation, messages: await repo.listMessages(conversation.id) });
});

const incoming = guard(false, async (req, res, projectId) => {
  const b = req.body || {};
  const contactId = b.contact_id ? Number(b.contact_id) : null;
  if (contactId) { const c = await repo.getContact(contactId); if (!c || c.project_id !== projectId) return res.status(404).json({ message: "Contact not found" }); }
  const channel = ["EMAIL", "WHATSAPP"].includes(b.channel) ? b.channel : "EMAIL";
  res.status(201).json(await service.ingestIncoming({ projectId, contactId, channel, subject: b.subject, body: b.body, user: req.user }));
});

const sendMessage = guard(true, async (req, res, projectId) => {
  res.json(await service.approveAndSend({ messageId: Number(req.params.id), user: req.user, body: typeof (req.body || {}).body === "string" ? req.body.body : undefined, projectId }));
});

const rejectMessage = guard(true, async (req, res, projectId) => { res.json(await service.rejectDraft({ messageId: Number(req.params.id), projectId })); });

const proposeMeeting = guard(true, async (req, res, projectId) => {
  const b = req.body || {};
  res.status(201).json(await service.proposeMeeting({ projectId, contactId: Number(b.contact_id), title: b.title, topics: Array.isArray(b.topics) ? b.topics.slice(0, 10) : [], agenda: b.agenda, user: req.user }));
});

const meetingReply = guard(true, async (req, res, projectId) => {
  res.json(await service.handleMeetingReply({ meetingId: Number(req.params.id), projectId, text: (req.body || {}).text, user: req.user }));
});

const cancelMeeting = guard(true, async (req, res, projectId) => { res.json(await service.cancelMeeting({ meetingId: Number(req.params.id), projectId, user: req.user })); });

const CATEGORIES = ["seal", "seal_system", "motor", "pump", "coupling", "other"];

const saveFact = guard(true, async (req, res, projectId) => {
  const b = req.body || {};
  if (!String(b.equipment_tag || "").trim() || !String(b.fact_key || "").trim() || !String(b.fact_value || "").trim()) return res.status(400).json({ message: "Equipment tag, name and value are required" });
  if (!CATEGORIES.includes(b.category)) return res.status(400).json({ message: "Category must be one of: " + CATEGORIES.join(", ") });
  res.status(201).json(await repo.upsertFact(projectId, { equipment_tag: String(b.equipment_tag).trim(), category: b.category, fact_key: String(b.fact_key).trim(), fact_value: String(b.fact_value).trim(), unit: b.unit, source_document_id: b.source_document_id, source_note: b.source_note }));
});

const verifyFact = guard(true, async (req, res, projectId) => {
  const row = await repo.verifyFact(projectId, Number(req.params.id), req.user.user_id, (req.body || {}).verified !== false);
  if (!row) return res.status(404).json({ message: "Fact not found" });
  res.json(row);
});

const removeFact = guard(true, async (req, res, projectId) => { await repo.deleteFact(projectId, Number(req.params.id)); res.json({ ok: true }); });

// ------------------------------------------------------------------ WhatsApp webhook (Meta)

// GET: Meta checks the callback URL once with your verify token
function whatsappVerify(req, res) {
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === token) return res.status(200).send(String(req.query["hub.challenge"] || ""));
  res.sendStatus(403);
}

function validSignature(req) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !req.rawBody) return false;
  const header = String(req.headers["x-hub-signature-256"] || "");
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(req.rawBody).digest("hex");
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// POST: customer wrote on WhatsApp -> stored + grounded draft reply waits for a person.
// Without WHATSAPP_APP_SECRET (and the raw body) every call is refused: nobody can inject messages.
async function whatsappReceive(req, res) {
  try {
    if (!process.env.WHATSAPP_APP_SECRET) return res.status(503).json({ message: "Set WHATSAPP_APP_SECRET to accept WhatsApp messages" });
    if (!validSignature(req)) return res.sendStatus(401);

    const entries = (req.body && req.body.entry) || [];
    for (const entry of entries) {
      for (const change of entry.changes || []) {
        for (const msg of (change.value && change.value.messages) || []) {
          if (msg.type !== "text" || !msg.text || !msg.text.body) continue;
          const digits = String(msg.from || "").replace(/[^\d]/g, "");
          const contacts = await repo.findContactsByWhatsApp(digits);
          if (contacts.length !== 1) { console.warn("WhatsApp message from " + (contacts.length ? "a number used in several projects" : "an unknown number") + " ignored"); continue; }
          await service.ingestIncoming({ projectId: contacts[0].project_id, contactId: contacts[0].id, channel: "WHATSAPP", subject: "WhatsApp", body: msg.text.body, user: null });
        }
      }
    }
    res.sendStatus(200);
  } catch (error) {
    console.error("WHATSAPP WEBHOOK ERROR:", error);
    res.sendStatus(200); // never make Meta retry forever
  }
}

module.exports = { overview, saveSettings, addContact, removeContact, messages, incoming, sendMessage, rejectMessage, proposeMeeting, meetingReply, cancelMeeting, saveFact, verifyFact, removeFact, whatsappVerify, whatsappReceive, validSignature };
