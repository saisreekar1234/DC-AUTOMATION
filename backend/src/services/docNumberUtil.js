'use strict';

// Document numbers are copied between Excel, PDF and e-mail, and come out with
// look-alike characters: non-breaking hyphen (U+2011), en dash, spaces, different case.
//   "SDOC‐30201‐50227‑A0"  ==  "SDOC-30201-50227-A0"
// looseKey() strips everything except letters and digits so such numbers compare equal.

function normalizeDocNumber(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\u2010-\u2015\u2212\u00ad]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function looseKey(value) {
  return normalizeDocNumber(value).replace(/[^A-Z0-9]/g, '');
}

module.exports = { normalizeDocNumber, looseKey };
