'use strict';

// Outgoing channels.  Both take an injectable transport so they can be tested without internet.
//   EMAIL     SMTP  (npm install nodemailer;  SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS SMTP_FROM in .env)
//   WHATSAPP  Meta WhatsApp Cloud API  (WHATSAPP_TOKEN, WHATSAPP_PHONE_ID in .env)
//             Free text only works inside 24 h after the customer wrote; the first message to a
//             customer must be an approved TEMPLATE (pass options.template).

function disclosure(settings) {
  const company = settings.company_name || 'Sulzer Pumps Pvt Ltd';
  const on = settings.sender_name ? ' on behalf of ' + settings.sender_name : '';
  return 'This message was prepared by the AI project assistant of ' + company + on + '. Reply to this message to reach the project team.';
}

function withFooter(body, settings, channel) {
  const signature = settings.signature ? '\n\n' + settings.signature : (settings.sender_name ? '\n\nBest regards,\n' + settings.sender_name + '\n' + (settings.company_name || '') : '');
  const note = channel === 'WHATSAPP' ? '\n\n(AI assistant of ' + (settings.company_name || 'Sulzer Pumps Pvt Ltd') + ')' : '\n\n--\n' + disclosure(settings);
  return String(body).trim() + signature + note;
}

async function sendEmail({ to, subject, text, ics, settings, transport }) {
  const from = process.env.SMTP_FROM || settings.sender_email;
  if (!to) throw new Error('The contact has no e-mail address');
  if (!from) throw new Error('No sender address: set SMTP_FROM in .env or the sender e-mail in the Project Manager settings');

  let t = transport;
  if (!t) {
    let nodemailer;
    try { nodemailer = require('nodemailer'); } catch (e) { throw new Error("E-mail needs the 'nodemailer' package: run  npm install nodemailer  in backend/"); }
    if (!process.env.SMTP_HOST) throw new Error('E-mail is not configured: set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM in backend/.env');
    t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT) === 465, auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
  }

  const message = { from, to, subject, text: withFooter(text, settings, 'EMAIL') };
  if (ics) message.icalEvent = { method: /METHOD:CANCEL/.test(ics) ? 'CANCEL' : 'REQUEST', content: ics };
  const info = await t.sendMail(message);
  return { externalId: (info && (info.messageId || info.id)) || null };
}

async function sendWhatsApp({ to, text, settings, template, fetchImpl }) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_ID;
  if (!token || !phoneId) throw new Error('WhatsApp is not configured: set WHATSAPP_TOKEN and WHATSAPP_PHONE_ID in backend/.env');
  const number = String(to || '').replace(/[^\d]/g, '');
  if (number.length < 8) throw new Error('The contact has no valid WhatsApp number (use international format, e.g. 919812345678)');

  const payload = template
    ? { messaging_product: 'whatsapp', to: number, type: 'template', template }
    : { messaging_product: 'whatsapp', to: number, type: 'text', text: { preview_url: false, body: withFooter(text, settings, 'WHATSAPP') } };

  const response = await (fetchImpl || fetch)('https://graph.facebook.com/v20.0/' + phoneId + '/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('WhatsApp API answered ' + response.status + (data && data.error ? ': ' + data.error.message : ''));
  return { externalId: data.messages && data.messages[0] ? data.messages[0].id : null };
}

module.exports = { sendEmail, sendWhatsApp, withFooter, disclosure };
