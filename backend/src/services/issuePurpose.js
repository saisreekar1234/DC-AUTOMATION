'use strict';

// Issue purpose of a revision: "ISSUED FOR REVIEW", "IFC", "Issued for Company Approval (IFA)" ...
//   describePurpose(text, fallbackText) -> { code: "IFR", text: "ISSUED FOR REVIEW (IFR)" }
// The code is read from the text when it is there, otherwise worked out from the wording.
// Placeholders written by the MDR import ("Imported from VDRL") are NOT a purpose and are ignored.

const CODES = {
  IFR: 'ISSUED FOR REVIEW', IFA: 'ISSUED FOR APPROVAL', IFI: 'ISSUED FOR INFORMATION', IFC: 'ISSUED FOR CONSTRUCTION',
  IFU: 'ISSUED FOR USE', IFB: 'ISSUED FOR BID', IFD: 'ISSUED FOR DESIGN', IFH: 'ISSUED FOR HAZOP', IFQ: 'ISSUED FOR QUOTATION',
  IFP: 'ISSUED FOR PURCHASE', IFT: 'ISSUED FOR TENDER', IFE: 'ISSUED FOR ENQUIRY', AFC: 'APPROVED FOR CONSTRUCTION', ICR: 'ISSUED FOR REVIEW',
};

// the longer / more specific wording first
const PHRASES = [
  [/approved\s+for\s+construction/i, 'AFC'],
  [/for\s+(?:company\s+|client\s+|customer\s+)?approval/i, 'IFA'],
  [/for\s+(?:company\s+|client\s+|customer\s+)?review/i, 'IFR'],
  [/for\s+information|for\s+info\b/i, 'IFI'],
  [/for\s+construction/i, 'IFC'],
  [/for\s+use\b/i, 'IFU'],
  [/for\s+(?:bid|tender)/i, 'IFB'],
  [/for\s+design/i, 'IFD'],
  [/for\s+hazop/i, 'IFH'],
  [/for\s+quot/i, 'IFQ'],
  [/for\s+purchase/i, 'IFP'],
  [/for\s+(?:enquiry|inquiry)/i, 'IFE'],
];

const PLACEHOLDER = /^(imported(\s+from\s+vdrl)?|n\/?a|none|null|-+|\u2014)$/i;
const CODE_RE = /\b(IFR|IFA|IFI|IFC|IFU|IFB|IFD|IFH|IFQ|IFP|IFT|IFE|AFC|ICR)\b/i;

function describePurpose(...candidates) {
  const raw = candidates.map((c) => String(c === null || c === undefined ? '' : c).replace(/\s+/g, ' ').trim()).find((c) => c && !PLACEHOLDER.test(c));
  if (!raw) return { code: '', text: '' };

  const explicit = CODE_RE.exec(raw);
  if (explicit) {
    const code = explicit[1].toUpperCase();
    // just "IFC" (or "(IFC)") -> spell it out
    if (raw.replace(/[()\s.-]/g, '').toUpperCase() === code && CODES[code]) return { code, text: CODES[code] + ' (' + code + ')' };
    return { code, text: raw };
  }

  for (const [re, code] of PHRASES) if (re.test(raw)) return { code, text: raw + ' (' + code + ')' };
  return { code: '', text: raw };
}

module.exports = { describePurpose, CODES };
