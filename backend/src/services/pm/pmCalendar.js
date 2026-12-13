'use strict';

// Meeting slots in a time zone + the .ics calendar invite.  No libraries: Intl handles the time zones.

function offsetMinutes(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

// wall-clock time in a zone -> UTC milliseconds
function zonedToUtc(y, m, d, h, mi, timeZone) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let utc = guess - offsetMinutes(guess, timeZone) * 60000;
  utc = guess - offsetMinutes(utc, timeZone) * 60000; // second pass for days where the offset changes
  return utc;
}

function localParts(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(utcMs));
  const o = {};
  parts.forEach((p) => { o[p.type] = p.value; });
  return { year: Number(o.year), month: Number(o.month), day: Number(o.day), hour: Number(o.hour), minute: Number(o.minute), weekday: o.weekday };
}

function label(startMs, endMs, timeZone) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(startMs));
  const time = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  const zone = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(new Date(startMs)).find((p) => p.type === 'timeZoneName').value;
  return day + ', ' + time(startMs) + '-' + time(endMs) + ' ' + zone + ' (' + timeZone + ')';
}

// next working days, two slots a day (late morning / mid afternoon), inside working hours
function proposeSlots({ now = Date.now(), timeZone = 'Asia/Kolkata', workStart = 9, workEnd = 17, minutes = 45, count = 4, busy = [] } = {}) {
  const hours = [Math.min(workStart + 1, workEnd - 1), Math.min(workStart + 5, workEnd - 1)];
  const slots = [];
  const base = localParts(now, timeZone);
  let dayCursor = Date.UTC(base.year, base.month - 1, base.day);

  for (let guard = 0; guard < 21 && slots.length < count; guard += 1) {
    dayCursor += 86400000;
    const d = new Date(dayCursor);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    for (const h of hours) {
      if (slots.length >= count) break;
      const startMs = zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, 0, timeZone);
      const endMs = startMs + minutes * 60000;
      const lp = localParts(endMs, timeZone);
      if (lp.hour * 60 + lp.minute > workEnd * 60) continue;
      if (busy.some((b) => startMs < b.end && endMs > b.start)) continue;
      slots.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), label: label(startMs, endMs, timeZone) });
    }
  }
  return slots;
}

// ---------------------------------------------------------------- .ics

function icsEscape(text) {
  return String(text || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function fold(line) {
  const out = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut -= 1;
    out.push(rest.slice(0, cut));
    rest = ' ' + rest.slice(cut);
  }
  out.push(rest);
  return out.join('\r\n');
}

function icsStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function buildIcs({ uid, start, end, title, description, location, organizer, attendee, sequence = 0, method = 'REQUEST' }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DC Automation//Project Manager//EN', 'CALSCALE:GREGORIAN', 'METHOD:' + method,
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + icsStamp(Date.now()),
    'DTSTART:' + icsStamp(Date.parse(start)),
    'DTEND:' + icsStamp(Date.parse(end)),
    'SEQUENCE:' + sequence,
    'SUMMARY:' + icsEscape(title),
    'DESCRIPTION:' + icsEscape(description),
  ];
  if (location) lines.push('LOCATION:' + icsEscape(location));
  if (organizer && organizer.email) lines.push('ORGANIZER;CN=' + icsEscape(organizer.name || organizer.email) + ':mailto:' + organizer.email);
  if (attendee && attendee.email) lines.push('ATTENDEE;CN=' + icsEscape(attendee.name || attendee.email) + ';RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:' + attendee.email);
  lines.push('STATUS:' + (method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'), 'END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { proposeSlots, zonedToUtc, offsetMinutes, localParts, buildIcs, label };
