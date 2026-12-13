'use strict';

// ======================================================================
// Project Manager assistant - orchestration
//
//   ingestIncoming()      customer message (e-mail text / WhatsApp) -> stored, grounded draft reply
//   approveAndSend()      a person approves (optionally edits) a draft -> sent on its channel
//   proposeMeeting()      e-mail the customer 4 slots, ask for their availability
//   handleMeetingReply()  customer answers -> accepted / counter-proposal / declined / unclear
//   cancelMeeting()
//
// Autonomy (per project):  APPROVAL (default)  every outgoing message waits for a person
//                          AUTO_SCHEDULING     meeting proposals/confirmations go out by themselves;
//                                              technical answers ALWAYS wait for a person
// Every outgoing message carries a line saying it was prepared by the AI project assistant.
// ======================================================================

const grounding = require('./pmGrounding');
const aiDefault = require('./pmAi');
const calendarDefault = require('./pmCalendar');
const channelsDefault = require('./pmChannels');

function statusError(message, statusCode) { const e = new Error(message); e.statusCode = statusCode; return e; }

function uniqueBy(list, key) { const seen = new Set(); return list.filter((x) => (seen.has(x[key]) ? false : seen.add(x[key]))); }

function createService(deps) {
  const { repo, docs } = deps;
  const ai = deps.ai || aiDefault;
  const calendar = deps.calendar || calendarDefault;
  const channels = deps.channels || channelsDefault;
  const now = deps.now || (() => Date.now());
  const aiOptions = deps.aiOptions || {};

  // ------------------------------------------------------------ technical / project questions

  async function ingestIncoming({ projectId, contactId, channel = 'EMAIL', subject, body, user }) {
    if (!String(body || '').trim()) throw statusError('The customer message is empty', 400);
    const project = await repo.getProject(projectId);
    if (!project) throw statusError('Project not found', 404);
    const settings = await repo.getSettings(projectId);

    const conversation = await repo.findOrCreateConversation(projectId, contactId || null, channel, subject || null);
    const incoming = await repo.addMessage({ conversation_id: conversation.id, direction: 'IN', channel, body: String(body).trim(), status: 'RECEIVED', created_by: user ? user.user_id : null });
    await repo.touchConversation(conversation.id);

    const [documents, facts] = await Promise.all([docs(projectId), repo.listFacts(projectId)]);
    const topics = grounding.detectTopics(body);
    const mentions = grounding.findMentions(body, documents, facts);
    // facts: those of the equipment tags named in the message; otherwise the facts of the topics asked about
    const chosenFacts = mentions.tags.length ? mentions.tagFacts : facts.filter((f) => topics.includes(f.category)).slice(0, 40);
    const context = grounding.buildContext({ project, documents: mentions.documents, facts: uniqueBy(chosenFacts, 'id') });

    const draft = await ai.draftReply({ settings, project, context, incoming: body, topics, options: aiOptions });

    let needsHuman = draft.needs_human;
    let reason = draft.reason;
    if (!draft.ok) { needsHuman = true; }
    if (!mentions.documents.length && !chosenFacts.length && topics.length) {
      needsHuman = true;
      reason = ('No project data was found for this technical question. ' + reason).trim();
    }

    const message = await repo.addMessage({
      conversation_id: conversation.id, direction: 'OUT', channel, body: draft.reply || '', status: 'DRAFT', ai_generated: draft.ok,
      needs_human: needsHuman, needs_human_reason: reason || null,
      grounding: { kind: 'REPLY', cited: draft.cited || [], citations: context.citations, topics, context_text: context.text },
      created_by: user ? user.user_id : null,
    });
    return { conversation, incoming, draft: message };
  }

  // ------------------------------------------------------------ sending

  async function approveAndSend({ messageId, user, body, projectId }) {
    const message = await repo.getMessage(messageId);
    if (!message) throw statusError('Message not found', 404);
    const conversation = await repo.getConversation(message.conversation_id);
    if (projectId && conversation.project_id !== Number(projectId)) throw statusError('Message not found', 404);
    if (message.status !== 'DRAFT') throw statusError('Only a draft can be sent', 409);

    const text = body !== undefined ? String(body) : message.body;
    if (!text.trim()) throw statusError('The message is empty', 400);

    const settings = await repo.getSettings(conversation.project_id);
    const contact = conversation.contact_id ? await repo.getContact(conversation.contact_id) : null;
    const meta = message.grounding || {};

    try {
      let result;
      if (message.channel === 'WHATSAPP') {
        result = await channels.sendWhatsApp({ to: contact && contact.whatsapp_number, text, settings });
      } else {
        result = await channels.sendEmail({ to: contact && contact.email, subject: conversation.subject || 'Project ' + conversation.project_id, text, ics: meta.ics || null, settings });
      }
      return repo.updateMessage(messageId, { body: text, status: 'SENT', external_id: result.externalId, approved_by: user ? user.user_id : null, sent_at: new Date(now()).toISOString(), error_message: null });
    } catch (error) {
      await repo.updateMessage(messageId, { body: text, status: 'FAILED', error_message: error.message, approved_by: user ? user.user_id : null });
      throw statusError('Could not send: ' + error.message, 502);
    }
  }

  async function rejectDraft({ messageId, projectId }) {
    const message = await repo.getMessage(messageId);
    if (!message) throw statusError('Message not found', 404);
    const conversation = await repo.getConversation(message.conversation_id);
    if (projectId && conversation.project_id !== Number(projectId)) throw statusError('Message not found', 404);
    if (message.status !== 'DRAFT') throw statusError('Only a draft can be rejected', 409);
    return repo.updateMessage(messageId, { status: 'REJECTED' });
  }

  // ------------------------------------------------------------ meetings

  function proposalEmail({ contact, settings, meeting, slots }) {
    const topics = (meeting.topics || []).map((t) => String(t).replace(/_/g, ' '));
    const list = slots.map((s, i) => (i + 1) + '. ' + s.label).join('\n');
    return [
      'Dear ' + (contact.name || 'Sir/Madam') + ',',
      '',
      'We would like to schedule a short call regarding: ' + meeting.title + '.' + (topics.length ? '\nTopics to cover: ' + topics.join(', ') + '.' : ''),
      meeting.agenda ? '\nAgenda:\n' + meeting.agenda : '',
      '',
      'Could you please let us know which of these times suits you?',
      '',
      list,
      '',
      'Reply with the number of the slot, or suggest another time that works for you (please mention your time zone).',
    ].filter((l) => l !== null).join('\n');
  }

  async function proposeMeeting({ projectId, contactId, title, topics, agenda, user }) {
    const settings = await repo.getSettings(projectId);
    const contact = await repo.getContact(contactId);
    if (!contact || contact.project_id !== Number(projectId)) throw statusError('Contact not found', 404);
    if (!contact.email) throw statusError('The contact has no e-mail address', 400);
    if (!String(title || '').trim()) throw statusError('A meeting title is required', 400);

    const busy = await repo.confirmedBusy(projectId);
    const slots = calendar.proposeSlots({ now: now(), timeZone: settings.timezone, workStart: settings.work_start_hour, workEnd: settings.work_end_hour, minutes: settings.meeting_minutes, count: 4, busy });
    const conversation = await repo.findOrCreateConversation(projectId, contact.id, 'EMAIL', 'Meeting: ' + String(title).trim());
    const meeting = await repo.createMeeting({
      project_id: projectId, contact_id: contact.id, conversation_id: conversation.id, title: String(title).trim(), agenda, topics: topics || [], status: 'PROPOSED',
      proposed_slots: slots, timezone: settings.timezone, meeting_link: settings.meeting_link,
      ics_uid: 'pm-' + projectId + '-' + now() + '-' + Math.floor(Math.random() * 1e6) + '@dc-automation', created_by: user ? user.user_id : null,
    });

    const draft = await repo.addMessage({
      conversation_id: conversation.id, direction: 'OUT', channel: 'EMAIL', body: proposalEmail({ contact, settings, meeting, slots }), status: 'DRAFT',
      ai_generated: true, grounding: { kind: 'MEETING_PROPOSAL', meeting_id: meeting.id }, created_by: user ? user.user_id : null,
    });

    let sent = draft;
    if (settings.autonomy === 'AUTO_SCHEDULING') sent = await approveAndSend({ messageId: draft.id, user: null });
    return { meeting, message: sent, auto_sent: sent.status === 'SENT' };
  }

  function confirmationText({ contact, settings, meeting, slot }) {
    return [
      'Dear ' + (contact.name || 'Sir/Madam') + ',',
      '',
      'Thank you. The meeting is confirmed:',
      '',
      meeting.title,
      slot.label,
      meeting.meeting_link ? 'Join: ' + meeting.meeting_link : 'The joining details will follow.',
      meeting.agenda ? '\nAgenda:\n' + meeting.agenda : '',
      '',
      'A calendar invitation is attached.',
    ].join('\n');
  }

  async function confirmAt({ meeting, contact, settings, start, user }) {
    const end = new Date(Date.parse(start) + settings.meeting_minutes * 60000).toISOString();
    const slot = { start, end, label: calendar.label(Date.parse(start), Date.parse(end), settings.timezone) };
    const ics = calendar.buildIcs({
      uid: meeting.ics_uid, start, end, title: meeting.title, description: (meeting.agenda || '') + (meeting.topics && meeting.topics.length ? '\nTopics: ' + meeting.topics.join(', ') : ''),
      location: meeting.meeting_link, organizer: { name: settings.sender_name, email: settings.sender_email || process.env.SMTP_FROM }, attendee: { name: contact.name, email: contact.email },
    });
    const updated = await repo.updateMeeting(meeting.id, { status: 'CONFIRMED', confirmed_start: start, confirmed_end: end });
    const draft = await repo.addMessage({
      conversation_id: meeting.conversation_id, direction: 'OUT', channel: 'EMAIL', body: confirmationText({ contact, settings, meeting, slot }), status: 'DRAFT',
      ai_generated: true, grounding: { kind: 'MEETING_CONFIRMATION', meeting_id: meeting.id, ics }, created_by: user ? user.user_id : null,
    });
    const sent = settings.autonomy === 'AUTO_SCHEDULING' ? await approveAndSend({ messageId: draft.id, user: null }) : draft;
    return { meeting: updated, message: sent };
  }

  async function handleMeetingReply({ meetingId, projectId, text, user }) {
    const meeting = await repo.getMeeting(meetingId);
    if (!meeting || (projectId && meeting.project_id !== Number(projectId))) throw statusError('Meeting not found', 404);
    if (meeting.status !== 'PROPOSED') throw statusError('This meeting is already ' + meeting.status.toLowerCase(), 409);
    if (!String(text || '').trim()) throw statusError('The reply is empty', 400);

    const settings = await repo.getSettings(meeting.project_id);
    const contact = await repo.getContact(meeting.contact_id);
    await repo.addMessage({ conversation_id: meeting.conversation_id, direction: 'IN', channel: 'EMAIL', body: String(text).trim(), status: 'RECEIVED', created_by: user ? user.user_id : null });
    await repo.touchConversation(meeting.conversation_id);

    const slots = meeting.proposed_slots || [];
    const intent = await ai.classifyMeetingReply({ text, slots, timezone: settings.timezone, now: now(), options: aiOptions });

    if (intent.intent === 'accept') {
      const result = await confirmAt({ meeting, contact, settings, start: slots[intent.slot_index].start, user });
      return Object.assign({ intent: 'accept' }, result);
    }

    if (intent.intent === 'counter') {
      const startMs = Date.parse(intent.proposed_start);
      const endMs = startMs + settings.meeting_minutes * 60000;
      const lp = calendar.localParts(startMs, settings.timezone);
      const lpEnd = calendar.localParts(endMs, settings.timezone);
      const weekend = lp.weekday === 'Sat' || lp.weekday === 'Sun';
      const inHours = lp.hour >= settings.work_start_hour && lpEnd.hour * 60 + lpEnd.minute <= settings.work_end_hour * 60;
      const busy = (await repo.confirmedBusy(meeting.project_id)).some((b) => startMs < b.end && endMs > b.start);
      if (!weekend && inHours && !busy) {
        const result = await confirmAt({ meeting, contact, settings, start: new Date(startMs).toISOString(), user });
        return Object.assign({ intent: 'counter-accepted' }, result);
      }
      // cannot take that time: offer new slots, but a person decides what to write
      const fresh = calendar.proposeSlots({ now: now(), timeZone: settings.timezone, workStart: settings.work_start_hour, workEnd: settings.work_end_hour, minutes: settings.meeting_minutes, count: 4, busy: await repo.confirmedBusy(meeting.project_id) });
      const updated = await repo.updateMeeting(meeting.id, { proposed_slots: fresh });
      const draft = await repo.addMessage({
        conversation_id: meeting.conversation_id, direction: 'OUT', channel: 'EMAIL', status: 'DRAFT', ai_generated: true, needs_human: true,
        needs_human_reason: 'The customer proposed ' + intent.proposed_start + ', which is outside working hours or already booked.',
        body: ['Dear ' + (contact.name || 'Sir/Madam') + ',', '', 'Thank you for your reply. Unfortunately that time is not available on our side. Could you please let us know if one of these suits you?', '', fresh.map((s, i) => (i + 1) + '. ' + s.label).join('\n'), '', 'Reply with the number of the slot, or suggest another time.'].join('\n'),
        grounding: { kind: 'MEETING_PROPOSAL', meeting_id: meeting.id }, created_by: user ? user.user_id : null,
      });
      return { intent: 'counter-unavailable', meeting: updated, message: draft };
    }

    if (intent.intent === 'decline') {
      const updated = await repo.updateMeeting(meeting.id, { status: 'DECLINED' });
      const draft = await repo.addMessage({
        conversation_id: meeting.conversation_id, direction: 'OUT', channel: 'EMAIL', status: 'DRAFT', ai_generated: true,
        body: 'Dear ' + (contact.name || 'Sir/Madam') + ',\n\nThank you for letting us know. We have cancelled the meeting request. Please contact us whenever you would like to discuss this.',
        grounding: { kind: 'MEETING_DECLINED', meeting_id: meeting.id }, created_by: user ? user.user_id : null,
      });
      return { intent: 'decline', meeting: updated, message: draft };
    }

    const draft = await repo.addMessage({
      conversation_id: meeting.conversation_id, direction: 'OUT', channel: 'EMAIL', status: 'DRAFT', body: '', ai_generated: false, needs_human: true,
      needs_human_reason: 'The assistant could not tell what the customer wants (' + (intent.note || 'unclear reply') + '). Please read their message and answer.',
      grounding: { kind: 'MEETING_UNCLEAR', meeting_id: meeting.id }, created_by: user ? user.user_id : null,
    });
    return { intent: 'unclear', meeting, message: draft };
  }

  async function cancelMeeting({ meetingId, projectId, user }) {
    const meeting = await repo.getMeeting(meetingId);
    if (!meeting || (projectId && meeting.project_id !== Number(projectId))) throw statusError('Meeting not found', 404);
    if (['CANCELLED', 'COMPLETED', 'DECLINED'].includes(meeting.status)) throw statusError('This meeting is already ' + meeting.status.toLowerCase(), 409);
    const settings = await repo.getSettings(meeting.project_id);
    const contact = await repo.getContact(meeting.contact_id);
    const wasConfirmed = meeting.status === 'CONFIRMED';
    const updated = await repo.updateMeeting(meeting.id, { status: 'CANCELLED' });
    let message = null;
    if (wasConfirmed && contact && contact.email) {
      const ics = calendar.buildIcs({ uid: meeting.ics_uid, start: new Date(meeting.confirmed_start).toISOString(), end: new Date(meeting.confirmed_end).toISOString(), title: meeting.title, description: 'Cancelled', method: 'CANCEL', sequence: 1, organizer: { name: settings.sender_name, email: settings.sender_email || process.env.SMTP_FROM }, attendee: { name: contact.name, email: contact.email } });
      message = await repo.addMessage({
        conversation_id: meeting.conversation_id, direction: 'OUT', channel: 'EMAIL', status: 'DRAFT', ai_generated: true,
        body: 'Dear ' + contact.name + ',\n\nWe have to cancel the meeting "' + meeting.title + '". We apologise for the inconvenience and will propose a new time shortly.',
        grounding: { kind: 'MEETING_CANCELLED', meeting_id: meeting.id, ics }, created_by: user ? user.user_id : null,
      });
    }
    return { meeting: updated, message };
  }

  return { ingestIncoming, approveAndSend, rejectDraft, proposeMeeting, handleMeetingReply, cancelMeeting };
}

module.exports = { createService };
