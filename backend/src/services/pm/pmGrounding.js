'use strict';

// ======================================================================
// Grounding: decide WHAT the assistant may talk about, and check what it wrote.
//
//   detectTopics()          seal / seal system / motor / pump / coupling in the customer's text
//   findMentions()          register documents and equipment tags named in the text
//   buildContext()          the only facts the model gets, each with an id like [F7] / [D12]
//   ungroundedNumbers()     numbers in a reply that are in NEITHER the context NOR the customer's text
//
// A technical reply that contains a number nobody supplied is never sent automatically.
// ======================================================================

const { looseKey } = require('../docNumberUtil');

const TOPIC_PATTERNS = {
  seal: /\bseals?\b|mechanical seal|api ?682|\bgland\b|\bflush\b|\bquench\b/i,
  seal_system: /seal system|seal plan|\bplan ?(11|13|14|21|23|31|32|41|52|53[abc]?|54|61|62|65|72|74|75|76)\b|barrier fluid|buffer fluid|\bapi plan|pressuri[sz]ed seal|reservoir/i,
  motor: /\bmotors?\b|\bkw\b|\bhp\b|full load|\bstarter\b|\bvfd\b|\bvsd\b|ex ?d\b|\bie[1-4]\b|insulation class/i,
  pump: /\bpumps?\b|\bnpsh|\bhead\b|\bflow\b|impeller|duty point|\bbep\b|\bcasing\b|\bbearing/i,
  coupling: /\bcouplings?\b|spacer|flexible element|\bguard\b|alignment|api ?671/i,
};

function detectTopics(text) {
  const t = String(text || '');
  return Object.keys(TOPIC_PATTERNS).filter((k) => TOPIC_PATTERNS[k].test(t));
}

// 110-P-003, 24-G-602E ... (equipment tags look like  nn-L-nnn)
const TAG_RE = /\b\d{2,3}-[A-Z]{1,3}-\d{3,4}[A-Z]?\b/gi;

function findMentions(text, documents, facts) {
  const loose = looseKey(text);
  const docs = (documents || []).filter((d) => {
    return [d.document_number, d.customer_document_number, d.vendor_document_number]
      .map(looseKey)
      .some((k) => k && k.length >= 6 && loose.indexOf(k) >= 0);
  });

  const tags = new Set((String(text).match(TAG_RE) || []).map((t) => looseKey(t)));
  const tagged = (facts || []).filter((f) => tags.has(looseKey(f.equipment_tag)));
  return { documents: docs, tagFacts: tagged, tags: [...tags] };
}

function show(value) {
  if (!value) return '';
  if (value instanceof Date) return value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  return String(value).slice(0, 10);
}

// project / settings / documents / facts -> { text, citations: { "F7": "...", "D12": "..." } }
function buildContext({ project, documents, facts, meetings }) {
  const citations = {};
  const lines = [];

  lines.push('PROJECT: ' + [project.project_code, project.project_name].filter(Boolean).join(' - ') + (project.client_name ? ' (customer: ' + project.client_name + ')' : ''));

  if (documents && documents.length) {
    lines.push('', 'DOCUMENTS NAMED IN THE MESSAGE:');
    for (const d of documents) {
      const id = 'D' + d.id;
      const bits = [
        d.document_number,
        d.customer_document_number ? 'customer no. ' + d.customer_document_number : '',
        d.title ? '"' + d.title + '"' : '',
        d.current_revision_code ? 'current revision ' + d.current_revision_code : '',
        d.current_revision_status ? 'status ' + String(d.current_revision_status).replace(/_/g, ' ') : '',
        d.latest_customer_transmittal_reference
          ? 'latest customer transmittal ' + d.latest_customer_transmittal_reference +
            (d.latest_customer_transmittal_date ? ' dated ' + show(d.latest_customer_transmittal_date) : '') +
            (d.latest_customer_revision ? ' for rev ' + d.latest_customer_revision : '') +
            (d.latest_customer_response_code ? ', response code ' + d.latest_customer_response_code : '')
          : 'no customer transmittal on record',
        d.latest_sulzer_transmittal_number
          ? 'latest Sulzer submission ' + d.latest_sulzer_transmittal_number + (d.latest_sulzer_submission_date ? ' on ' + show(d.latest_sulzer_submission_date) : '') + (d.latest_sulzer_submission_revision ? ' (rev ' + d.latest_sulzer_submission_revision + ')' : '')
          : '',
        d.due_date ? 'due ' + show(d.due_date) : '',
        d.planning_responsible || d.active_responsible_person || d.responsible_person ? 'responsible ' + (d.planning_responsible || d.active_responsible_person || d.responsible_person) : '',
      ].filter(Boolean);
      lines.push('[' + id + '] ' + bits.join(' | '));
      citations[id] = d.document_number || String(d.id);
    }
  }

  if (facts && facts.length) {
    lines.push('', 'TECHNICAL FACTS (values from the project data):');
    for (const f of facts) {
      const id = 'F' + f.id;
      lines.push('[' + id + '] ' + f.equipment_tag + ' | ' + f.category + ' | ' + f.fact_key + ' = ' + f.fact_value + (f.unit ? ' ' + f.unit : '') + (f.verified ? ' (verified)' : ' (NOT VERIFIED by engineering - do not present as final)') + (f.source_note ? ' | source: ' + f.source_note : ''));
      citations[id] = f.equipment_tag + ' ' + f.fact_key;
    }
  }

  if (meetings && meetings.length) {
    lines.push('', 'MEETINGS:');
    for (const m of meetings) lines.push('- ' + m.title + ' | ' + m.status + (m.confirmed_start ? ' | ' + new Date(m.confirmed_start).toISOString() : ''));
  }

  return { text: lines.join('\n'), citations };
}

// ---- numbers -----------------------------------------------------------

const UNIT = '(?:barg?|bara|mm|cm|m3\\/h|m³\\/h|kw|hp|rpm|°c|°f|%|kg|lpm|psi|hz|kpa|mpa|nm|v|a|m)';
const NUMBER_RE = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/g;

function numbersIn(text) {
  return (String(text || '').match(NUMBER_RE) || []).map((n) => Number(n.replace(/,/g, ''))).filter((n) => Number.isFinite(n));
}

// numbers the reply states that appear nowhere in the context or in the customer's own message.
// Small whole numbers are ignored unless they carry a unit (list counts, "2 weeks" are not engineering values)
// identifiers (110-P-003, SDOC-30201-50227-A0, 2026-12-01) and the [F7]/[D5] ids are not engineering
// values: take them out before looking at numbers, on BOTH sides, so they can neither hide nor fake a value
function stripIdentifiers(text) {
  return String(text || '')
    .replace(/\[[DF]\d+\]/g, ' ')
    .replace(/[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+){2,}/g, ' ');
}

function ungroundedNumbers(reply, contextText, incomingText) {
  const known = new Set([...numbersIn(stripIdentifiers(contextText)), ...numbersIn(stripIdentifiers(incomingText))]);
  const bad = [];
  const text = stripIdentifiers(reply);
  const re = new RegExp('(-?\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|-?\\d+(?:\\.\\d+)?)(\\s*' + UNIT + '\\b)?', 'gi');
  let m;
  while ((m = re.exec(text))) {
    const value = Number(m[1].replace(/,/g, ''));
    const hasUnit = Boolean(m[2]);
    if (!Number.isFinite(value) || known.has(value)) continue;
    if (!hasUnit && Number.isInteger(value) && Math.abs(value) <= 31) continue; // counts, days of month
    if (!hasUnit && value >= 1990 && value <= 2100) continue;                    // years
    bad.push(m[0].trim());
  }
  return [...new Set(bad)];
}

module.exports = { detectTopics, findMentions, buildContext, ungroundedNumbers, numbersIn, TOPIC_PATTERNS };
