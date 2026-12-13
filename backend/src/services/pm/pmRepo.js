'use strict';

// Database access for the Project Manager assistant (plain SQL, no logic).
const pool = require('../../config/database');

async function one(sql, params) { const r = await pool.query(sql, params); return r.rows[0] || null; }
async function many(sql, params) { return (await pool.query(sql, params)).rows; }

function setClause(fields, allowed, startAt = 1) {
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  return { keys, sql: keys.map((k, i) => k + ' = $' + (startAt + i)).join(', '), values: keys.map((k) => fields[k]) };
}

const SETTINGS_FIELDS = ['autonomy', 'company_name', 'sender_name', 'sender_email', 'signature', 'timezone', 'work_start_hour', 'work_end_hour', 'meeting_minutes', 'meeting_link'];

const repo = {
  async getProject(projectId) {
    return one('SELECT id, project_code, project_name, client_name FROM projects WHERE id = $1', [projectId]);
  },

  async getSettings(projectId) {
    await pool.query('INSERT INTO pm_settings (project_id) VALUES ($1) ON CONFLICT (project_id) DO NOTHING', [projectId]);
    return one('SELECT * FROM pm_settings WHERE project_id = $1', [projectId]);
  },

  async saveSettings(projectId, fields) {
    await repo.getSettings(projectId);
    const set = setClause(fields, SETTINGS_FIELDS);
    if (!set.keys.length) return repo.getSettings(projectId);
    return one('UPDATE pm_settings SET ' + set.sql + ', updated_at = NOW() WHERE project_id = $' + (set.keys.length + 1) + ' RETURNING *', [...set.values, projectId]);
  },

  listContacts(projectId) { return many('SELECT * FROM pm_contacts WHERE project_id = $1 ORDER BY name', [projectId]); },
  getContact(id) { return one('SELECT * FROM pm_contacts WHERE id = $1', [id]); },
  createContact(projectId, c) {
    return one('INSERT INTO pm_contacts (project_id, name, email, whatsapp_number, company, role_title) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [projectId, c.name, c.email || null, c.whatsapp_number || null, c.company || null, c.role_title || null]);
  },
  async deleteContact(projectId, id) { await pool.query('DELETE FROM pm_contacts WHERE id = $1 AND project_id = $2', [id, projectId]); },
  findContactsByWhatsApp(digits) {
    return many("SELECT * FROM pm_contacts WHERE regexp_replace(COALESCE(whatsapp_number, ''), '[^0-9]', '', 'g') = $1", [digits]);
  },
  findContactByEmail(projectId, email) {
    return one('SELECT * FROM pm_contacts WHERE project_id = $1 AND lower(email) = lower($2) LIMIT 1', [projectId, email]);
  },

  async findOrCreateConversation(projectId, contactId, channel, subject) {
    if (contactId) {
      const found = await one("SELECT * FROM pm_conversations WHERE project_id = $1 AND contact_id = $2 AND channel = $3 AND status = 'OPEN' ORDER BY last_message_at DESC LIMIT 1", [projectId, contactId, channel]);
      if (found) return found;
    }
    return one('INSERT INTO pm_conversations (project_id, contact_id, channel, subject) VALUES ($1, $2, $3, $4) RETURNING *', [projectId, contactId || null, channel, subject || null]);
  },
  getConversation(id) { return one('SELECT * FROM pm_conversations WHERE id = $1', [id]); },
  listConversations(projectId) {
    return many(
      "SELECT cv.*, c.name AS contact_name, c.company AS contact_company, " +
      "(SELECT COUNT(*) FROM pm_messages m WHERE m.conversation_id = cv.id AND m.status = 'DRAFT')::int AS open_drafts " +
      "FROM pm_conversations cv LEFT JOIN pm_contacts c ON c.id = cv.contact_id " +
      "WHERE cv.project_id = $1 ORDER BY cv.last_message_at DESC LIMIT 100", [projectId]);
  },
  touchConversation(id) { return pool.query('UPDATE pm_conversations SET last_message_at = NOW() WHERE id = $1', [id]); },

  addMessage(m) {
    return one(
      'INSERT INTO pm_messages (conversation_id, direction, channel, body, status, ai_generated, needs_human, needs_human_reason, grounding, created_by) ' +
      'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *',
      [m.conversation_id, m.direction, m.channel, m.body, m.status, Boolean(m.ai_generated), Boolean(m.needs_human), m.needs_human_reason || null, m.grounding ? JSON.stringify(m.grounding) : null, m.created_by || null]);
  },
  listMessages(conversationId) { return many('SELECT * FROM pm_messages WHERE conversation_id = $1 ORDER BY created_at, id', [conversationId]); },
  getMessage(id) { return one('SELECT * FROM pm_messages WHERE id = $1', [id]); },
  async updateMessage(id, fields) {
    const set = setClause(fields, ['body', 'status', 'external_id', 'error_message', 'approved_by', 'sent_at', 'needs_human', 'needs_human_reason']);
    if (!set.keys.length) return repo.getMessage(id);
    return one('UPDATE pm_messages SET ' + set.sql + ' WHERE id = $' + (set.keys.length + 1) + ' RETURNING *', [...set.values, id]);
  },
  listDrafts(projectId) {
    return many(
      "SELECT m.*, cv.subject, cv.contact_id, c.name AS contact_name FROM pm_messages m JOIN pm_conversations cv ON cv.id = m.conversation_id " +
      "LEFT JOIN pm_contacts c ON c.id = cv.contact_id WHERE cv.project_id = $1 AND m.status = 'DRAFT' ORDER BY m.created_at DESC", [projectId]);
  },

  createMeeting(m) {
    return one(
      'INSERT INTO pm_meetings (project_id, contact_id, conversation_id, title, agenda, topics, status, proposed_slots, timezone, meeting_link, ics_uid, created_by) ' +
      'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *',
      [m.project_id, m.contact_id, m.conversation_id, m.title, m.agenda || null, JSON.stringify(m.topics || []), m.status || 'PROPOSED', JSON.stringify(m.proposed_slots || []), m.timezone, m.meeting_link || null, m.ics_uid || null, m.created_by || null]);
  },
  getMeeting(id) { return one('SELECT * FROM pm_meetings WHERE id = $1', [id]); },
  listMeetings(projectId) {
    return many('SELECT mt.*, c.name AS contact_name, c.email AS contact_email FROM pm_meetings mt LEFT JOIN pm_contacts c ON c.id = mt.contact_id WHERE mt.project_id = $1 ORDER BY mt.created_at DESC LIMIT 100', [projectId]);
  },
  async updateMeeting(id, fields) {
    const prepared = Object.assign({}, fields);
    if (prepared.proposed_slots) prepared.proposed_slots = JSON.stringify(prepared.proposed_slots);
    const set = setClause(prepared, ['status', 'proposed_slots', 'confirmed_start', 'confirmed_end', 'meeting_link', 'title', 'agenda']);
    if (!set.keys.length) return repo.getMeeting(id);
    return one('UPDATE pm_meetings SET ' + set.sql + ', updated_at = NOW() WHERE id = $' + (set.keys.length + 1) + ' RETURNING *', [...set.values, id]);
  },
  async confirmedBusy(projectId) {
    const rows = await many("SELECT confirmed_start, confirmed_end FROM pm_meetings WHERE project_id = $1 AND status = 'CONFIRMED' AND confirmed_end > NOW()", [projectId]);
    return rows.map((r) => ({ start: new Date(r.confirmed_start).getTime(), end: new Date(r.confirmed_end).getTime() }));
  },

  listFacts(projectId) { return many('SELECT * FROM pm_facts WHERE project_id = $1 ORDER BY equipment_tag, category, fact_key', [projectId]); },
  upsertFact(projectId, f) {
    return one(
      'INSERT INTO pm_facts (project_id, equipment_tag, category, fact_key, fact_value, unit, source_document_id, source_note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ' +
      'ON CONFLICT (project_id, equipment_tag, fact_key) DO UPDATE SET category = EXCLUDED.category, fact_value = EXCLUDED.fact_value, unit = EXCLUDED.unit, ' +
      'source_document_id = EXCLUDED.source_document_id, source_note = EXCLUDED.source_note, verified = FALSE, verified_by = NULL, updated_at = NOW() RETURNING *',
      [projectId, f.equipment_tag, f.category, f.fact_key, f.fact_value, f.unit || null, f.source_document_id || null, f.source_note || null]);
  },
  verifyFact(projectId, id, userId, verified) {
    return one('UPDATE pm_facts SET verified = $1, verified_by = $2, updated_at = NOW() WHERE id = $3 AND project_id = $4 RETURNING *', [Boolean(verified), verified ? userId : null, id, projectId]);
  },
  async deleteFact(projectId, id) { await pool.query('DELETE FROM pm_facts WHERE id = $1 AND project_id = $2', [id, projectId]); },
};

module.exports = repo;
