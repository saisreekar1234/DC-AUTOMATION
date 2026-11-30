const cron = require('node-cron');
const pool = require('../config/database');
const { sendPendingReminder } = require('../services/outlookMailer');

// Runs daily at 08:00 Asia/Kolkata. Assignment day is Day 1:
// Day 13 = assigned_at + 12 calendar days; Day 14 due = +13 days.
async function processDay13Reminders() {
  const result = await pool.query(`
    SELECT a.id AS assignment_id, a.document_id, a.responsible_user_id,
           u.name AS responsible_name, u.email AS responsible_email,
           d.document_number, d.title,
           COALESCE(r.revision_stage, r.stage, '') AS revision_stage,
           r.revision_code,
           (a.assigned_at + INTERVAL '13 days') AS due_at
      FROM document_responsibility_assignments a
      JOIN documents d ON d.id = a.document_id
      JOIN users u ON u.id = a.responsible_user_id AND u.is_active = TRUE
      LEFT JOIN LATERAL (
        SELECT rv.* FROM revisions rv
         WHERE rv.document_id = d.id
         ORDER BY CASE WHEN rv.id = d.current_revision_id THEN 0 ELSE 1 END,
                  rv.sequence_order DESC NULLS LAST, rv.id DESC
         LIMIT 1
      ) r ON TRUE
     WHERE a.is_active = TRUE
       AND a.completed_at IS NULL
       AND a.reminder_sent_at IS NULL
       AND ((a.assigned_at AT TIME ZONE 'Asia/Kolkata')::date + 12) =
           (NOW() AT TIME ZONE 'Asia/Kolkata')::date
       AND UPPER(COALESCE(r.status, 'PENDING')) NOT IN
           ('SUBMITTED','APPROVED','COMPLETED','CLOSED','ISSUED FOR USE')
     ORDER BY a.responsible_user_id, d.document_number`);

  const grouped = new Map();
  for (const row of result.rows) {
    if (!row.responsible_email) continue;
    const key = String(row.responsible_user_id);
    if (!grouped.has(key)) grouped.set(key, { name: row.responsible_name, email: row.responsible_email, rows: [] });
    grouped.get(key).rows.push(row);
  }

  const report = { recipients: 0, documents: 0, failures: [] };
  for (const [userId, group] of grouped) {
    try {
      await sendPendingReminder({ to: group.email, name: group.name, documents: group.rows });
      const ids = group.rows.map((row) => row.assignment_id);
      await pool.query(
        `UPDATE document_responsibility_assignments
            SET reminder_sent_at = NOW()
          WHERE id = ANY($1::bigint[]) AND is_active = TRUE AND reminder_sent_at IS NULL`,
        [ids]
      );
      report.recipients += 1;
      report.documents += ids.length;
    } catch (error) {
      console.error(`Day-13 reminder failed for user ${userId}:`, error.message);
      report.failures.push({ userId, message: error.message });
    }
  }
  console.log('Document day-13 reminder run:', report);
  return report;
}

function startDocumentReminderJob() {
  if (process.env.DOCUMENT_REMINDERS_ENABLED !== 'true') {
    console.log('Document reminder scheduler disabled (set DOCUMENT_REMINDERS_ENABLED=true to enable).');
    return null;
  }
  const expression = process.env.DOCUMENT_REMINDER_CRON || '0 8 * * *';
  const timezone = process.env.DOCUMENT_REMINDER_TIMEZONE || 'Asia/Kolkata';
  const task = cron.schedule(expression, () => {
    processDay13Reminders().catch((error) => console.error('Reminder job error:', error));
  }, { timezone });
  console.log(`Document reminder scheduler active: ${expression} (${timezone})`);
  return task;
}

module.exports = { startDocumentReminderJob, processDay13Reminders };
