const nodemailer = require('nodemailer');

let transporter;
function getTransporter() {
  if (transporter) return transporter;
  const required = ['OUTLOOK_EMAIL', 'OUTLOOK_PASSWORD'];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) throw new Error(`Missing Outlook configuration: ${missing.join(', ')}`);
  transporter = nodemailer.createTransport({
    host: process.env.OUTLOOK_SMTP_HOST || 'smtp.office365.com',
    port: Number(process.env.OUTLOOK_SMTP_PORT || 587),
    secure: false,
    requireTLS: true,
    auth: { user: process.env.OUTLOOK_EMAIL, pass: process.env.OUTLOOK_PASSWORD },
  });
  return transporter;
}

async function sendPendingReminder({ to, name, documents }) {
  const rows = documents.map((doc) => `
    <tr>
      <td>${escapeHtml(doc.document_number || '')}</td>
      <td>${escapeHtml(doc.title || '')}</td>
      <td>${escapeHtml(doc.revision_stage || doc.stage || '—')}</td>
      <td>${escapeHtml(doc.revision_code || '—')}</td>
      <td>${new Date(doc.due_at).toLocaleDateString('en-GB')}</td>
    </tr>`).join('');
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#202938">
    <p>Dear ${escapeHtml(name)},</p>
    <p>This is an automated day-13 reminder. The following documents are still pending from your end and are due on day 14 of their assignment cycle.</p>
    <table cellpadding="8" cellspacing="0" border="1" style="border-collapse:collapse;border-color:#d8dee8;width:100%">
      <thead style="background:#f1f4f8"><tr><th>Document Number</th><th>Document Title</th><th>Stage</th><th>Revision</th><th>Due Date</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p>Please arrange submission by the due dates shown above.</p>
    <p>Regards,<br>Document Control Automation</p>
    <small>This is an automatically generated email. Please do not reply to this mailbox unless it is monitored.</small>
  </body></html>`;
  return getTransporter().sendMail({
    from: process.env.OUTLOOK_FROM || process.env.OUTLOOK_EMAIL,
    to,
    subject: `Action Required: ${documents.length} pending document(s) – Day 13 reminder`,
    html,
  });
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
module.exports = { sendPendingReminder };
