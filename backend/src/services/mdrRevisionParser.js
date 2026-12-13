'use strict';

// ======================================================================
// MDR / VDRL revision-block parser  (pure functions, no database, no xlsx)
//
// Real project registers keep the history of every document as repeated
// column blocks, one block per revision, and every customer lays them out
// differently:
//
//   ADNOC  : "Rev. A" over  Transmittal No | Submission Date | Actual return date |
//                           Customer Transmittal No. | Approval Code
//   Saipem : "Submission Date Rev A", "Submission Transmittal Rev A",
//            "Officialy Received From Customer Date Rev A", ... "Approval Code"
//            (the last column carries NO revision letter)
//
// This module
//   * finds those blocks from the header text whatever the wording / order,
//   * reads each block for every row and repairs cells typed into the wrong
//     column (a date where a transmittal number belongs, ...),
//   * never turns text such as "ADNOC-038" into a date,
//   * works out the real CURRENT revision (the sheet's "current revision" column is
//     often stale or holds package names like "Lot 2"),
//   * cleans responsible-person names so "sagar mathre" / "Sagar Mathre " match.
// ======================================================================

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function clean(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return ymdFromDate(value);
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function norm(value) {
  return clean(value).toLowerCase().replace(/[\r\n]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function pad(n) { return String(n).padStart(2, '0'); }

function ymdFromDate(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function makeYmd(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (!(y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCMonth() !== m - 1) return null; // 31 Feb etc.
  return y + '-' + pad(m) + '-' + pad(d);
}

function fullYear(text) {
  if (String(text).length === 4) return Number(text);
  const n = Number(text);
  return n >= 70 ? 1900 + n : 2000 + n;
}

// Returns "YYYY-MM-DD" or null.  Deliberately strict: text that only LOOKS like something
// a Date parser would accept ("ADNOC-038" -> year 2038!) is NOT a date.
function dateValue(value, dateOrder = 'DMY') {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const year = value.getFullYear();
    if (year < 1990 || year > 2100) return null; // time-only cells come out as 1899
    return ymdFromDate(value);
  }

  if (typeof value === 'number') {
    if (value > 20000 && value < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
      return makeYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    return null;
  }

  const text = clean(value);
  if (!text) return null;
  let m;

  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(text))) return makeYmd(m[1], m[2], m[3]);

  if ((m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(text))) {
    let day = Number(m[1]);
    let month = Number(m[2]);
    if (dateOrder === 'MDY') { day = Number(m[2]); month = Number(m[1]); }
    return makeYmd(fullYear(m[3]), month, day);
  }

  if ((m = /^(\d{1,2})[ .\/-]([A-Za-z]{3,9})[ .,\/-]+(\d{2}|\d{4})$/.exec(text))) {
    const month = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()];
    return month ? makeYmd(fullYear(m[3]), month, m[1]) : null;
  }

  if ((m = /^([A-Za-z]{3,9})[ .]+(\d{1,2}),?\s+(\d{4})$/.exec(text))) {
    const month = MONTHS[m[1].slice(0, 4).toLowerCase()] || MONTHS[m[1].slice(0, 3).toLowerCase()];
    return month ? makeYmd(m[3], month, m[2]) : null;
  }

  return null;
}

// ----------------------------------------------------------------------
// revision codes
// ----------------------------------------------------------------------

function validRevisionCode(value) {
  const code = clean(value).toUpperCase();
  if (!code || /^(LOT\s*\d+|COMMON|N\/A|NA|NONE|—|-)$/.test(code)) return '';
  if (/\bLOT\b|\bCOMMON\b/.test(code)) return '';
  return /^([A-Z]{1,3}\d{0,3}|\d{1,3}[A-Z]?)$/.test(code) ? code : '';
}

const NOT_A_REVISION = new Set(['NO', 'ID', 'AT', 'OF', 'BY', 'ON', 'TO', 'IS', 'IN', 'AS', 'OR', 'IT', 'BE', 'DO', 'NA', 'NR']);

// "Rev. A Transmittal No" -> "A",  "Submission Date Rev B" -> "B",  "CURRENT REVISION" -> null
function revisionToken(header) {
  const text = clean(header);
  if (!text) return null;
  const m = /\brev(?:ision)?[ ._-]*([A-Za-z]{1,2}|\d{1,2})(?![A-Za-z0-9])/i.exec(text);
  if (!m) return null;
  const code = m[1].toUpperCase();
  if (NOT_A_REVISION.has(code)) return null;
  return validRevisionCode(code) || null;
}

function nextRevisionCode(code) {
  const c = String(code || '').toUpperCase();
  if (/^[A-Y]$/.test(c)) return String.fromCharCode(c.charCodeAt(0) + 1);
  if (/^\d+$/.test(c)) return String(Number(c) + 1);
  return c + '2';
}

// what does one header cell inside a revision block hold?
//   returns { field, prio } or null.  Lower prio number = preferred when several columns compete.
function classifyColumn(header) {
  const h = norm(String(header || '').replace(/\brev(?:ision)?[ ._-]*([A-Za-z]{1,2}|\d{1,2})(?![A-Za-z0-9])/ig, ' '));
  if (!h) return null;
  if (/\bplanned\b/.test(h)) return null;
  if (/\badvance\b/.test(h)) return { field: 'ignore', prio: 9 };

  const hasDate = /\bdate\b/.test(h);
  const hasTransmittal = /transmittal|trasnmittal|transmital/.test(h);

  if (/\bapproval\b|\bresponse code\b/.test(h)) return { field: 'approval', prio: 1 };

  if (hasTransmittal) {
    if (/customer|received|client|officia/.test(h)) return { field: 'customerTransmittal', prio: /officia|customer transmittal/.test(h) ? 1 : 2 };
    return { field: 'transmittal', prio: 1 };
  }

  if (hasDate) {
    if (/officia/.test(h)) return { field: 'returned', prio: 1 };
    if (/return/.test(h)) return { field: 'returned', prio: 1 };
    if (/received from/.test(h)) return { field: 'returned', prio: 2 };
    if (/received/.test(h)) return { field: 'returned', prio: 3 };
    if (/submission|submitted|submit|issue/.test(h)) return { field: 'submitted', prio: 1 };
    if (/revision date/.test(h)) return { field: 'revisionDate', prio: 1 };
  }
  return null;
}

// Finds the revision blocks.  headers = flattened header texts (one per column).
// -> [{ code, order, columns: { submitted: [{index,prio}], ... } }]   in left-to-right order
function buildRevisionGroups(headers) {
  const groups = [];
  const byCode = new Map();
  const duplicates = new Map(); // "H" -> the group that really is "I"
  let current = null;
  let lastAssignedIndex = -2;

  const addColumn = (group, field, index, prio) => {
    if (field === 'ignore') return;
    (group.columns[field] = group.columns[field] || []).push({ index, prio });
  };

  for (let i = 0; i < headers.length; i += 1) {
    const text = headers[i];
    if (!clean(text)) continue;
    const token = revisionToken(text);
    const cls = classifyColumn(text);

    if (token) {
      if (!cls) continue; // "Rev. A" on its own, or a column we do not use
      let group = duplicates.get(token) || byCode.get(token);
      // the same revision letter again with a field we already have = a typo'd next block ("Rev H" twice)
      // (two different "received" columns of one block are fine - they have different priorities)
      const sameAgain = group && (group.columns[cls.field] || []).some((c) => c.prio === cls.prio);
      if (sameAgain && !duplicates.get(token)) {
        const newCode = nextRevisionCode(groups[groups.length - 1].code);
        group = { code: newCode, order: groups.length, columns: {}, repeated_label: token };
        groups.push(group);
        byCode.set(newCode, group);
        duplicates.set(token, group);
      } else if (!group) {
        group = { code: token, order: groups.length, columns: {} };
        groups.push(group);
        byCode.set(token, group);
      }
      addColumn(group, cls.field, i, cls.prio);
      current = group;
      lastAssignedIndex = i;
      continue;
    }

    // a column without a revision letter that directly follows a block ("Approval Code")
    if (cls && current && i === lastAssignedIndex + 1) {
      addColumn(current, cls.field, i, cls.prio);
      lastAssignedIndex = i;
    }
  }
  return groups;
}

// first column that belongs to a revision block (used to stop summary columns from being
// mapped to a column inside the blocks)
function firstGroupColumn(headers) {
  const groups = buildRevisionGroups(headers);
  let first = -1;
  for (const group of groups) {
    for (const list of Object.values(group.columns)) {
      for (const col of list) if (first < 0 || col.index < first) first = col.index;
    }
  }
  return first;
}

// ----------------------------------------------------------------------
// reading + repairing one block of one row
// ----------------------------------------------------------------------

function pickColumn(row, list) {
  if (!list || !list.length) return '';
  const ordered = list.slice().sort((a, b) => a.prio - b.prio || a.index - b.index);
  for (const col of ordered) {
    const v = row[col.index];
    if (v !== undefined && v !== null && clean(v) !== '') return v;
  }
  return '';
}

function looksLikeCode(value) {
  const t = clean(value);
  return /^code\b/i.test(t) || /^[1-9]$/.test(t) || /^[A-D]$/i.test(t);
}

function hintOf(value) {
  const t = clean(value);
  if (/^(adnoc|admoc|adnoc)/i.test(t)) return 'customer';
  if (/(^|[\s-])sul(zer)?([\s-]|$)/i.test(t) && !/^adnoc/i.test(t)) return 'sulzer';
  return '';
}

function normalizeCode(value) {
  let t = clean(value);
  if (!t) return '';
  const m = /^code[\s:_-]*0*([0-9a-z]{1,3})\b(.*)$/i.exec(t);
  if (m && !m[2].trim()) return 'CODE-' + (/^\d$/.test(m[1]) ? '0' + m[1] : m[1].toUpperCase());
  return t;
}

// raw = { sub, sulTr, ret, custTr, code }  (values exactly as in the sheet)
function repairBlock(raw, dateOrder = 'DMY') {
  const slots = ['sub', 'sulTr', 'ret', 'custTr', 'code'];
  const val = {};
  for (const s of slots) val[s] = raw[s] === undefined || raw[s] === null ? '' : raw[s];
  const isDate = (v) => v !== '' && dateValue(v, dateOrder) !== null;
  const has = (v) => clean(v) !== '';

  const conflict =
    (has(val.sub) && !isDate(val.sub)) ||
    (has(val.ret) && !isDate(val.ret)) ||
    (has(val.sulTr) && isDate(val.sulTr)) ||
    (has(val.custTr) && isDate(val.custTr));

  if (!conflict) {
    return {
      entry: { submitted_date: dateValue(val.sub, dateOrder), transmittal_number: clean(val.sulTr) || null, customer_returned_date: dateValue(val.ret, dateOrder), customer_transmittal_number: clean(val.custTr) || null, approval_code: normalizeCode(val.code) || null },
      repaired: false,
    };
  }

  // cells were typed into the wrong columns: sort the values by what they look like
  const pool = slots.filter((s) => has(val[s])).map((s) => ({ slot: s, value: val[s] }));
  const dates = pool.filter((p) => isDate(p.value));
  const texts = pool.filter((p) => !isDate(p.value));

  let code = '';
  if (has(val.code) && !isDate(val.code) && looksLikeCode(val.code)) code = clean(val.code);
  const rest = texts.filter((p) => clean(p.value) !== code).map((p) => clean(p.value));
  if (!code) {
    const idx = rest.findIndex((t) => looksLikeCode(t) && rest.length > 2);
    if (idx >= 0) code = rest.splice(idx, 1)[0];
  }

  let sulTr = '';
  let custTr = '';
  const leftovers = [];
  for (const t of rest) {
    const hint = hintOf(t);
    if (hint === 'customer' && !custTr) custTr = t;
    else if (hint === 'sulzer' && !sulTr) sulTr = t;
    else leftovers.push(t);
  }
  for (const t of leftovers) {
    if (!sulTr) sulTr = t;
    else if (!custTr) custTr = t;
  }

  let sub = null;
  let ret = null;
  const ordered = dates.map((p) => ({ slot: p.slot, ymd: dateValue(p.value, dateOrder) }));
  if (ordered.length >= 2) { sub = ordered[0].ymd; ret = ordered[1].ymd; }
  else if (ordered.length === 1) {
    if (ordered[0].slot === 'ret') ret = ordered[0].ymd;
    else sub = ordered[0].ymd;
  }

  return {
    entry: { submitted_date: sub, transmittal_number: sulTr || null, customer_returned_date: ret, customer_transmittal_number: custTr || null, approval_code: normalizeCode(code) || null },
    repaired: true,
  };
}

function entryHasData(e) {
  return Boolean(e.submitted_date || e.transmittal_number || e.customer_returned_date || e.customer_transmittal_number || e.approval_code || e.revision_date);
}

// ----------------------------------------------------------------------
// one document row -> history, derived current revision, warnings
// ----------------------------------------------------------------------

// item: the parsed row (needs revision_code from the sheet); source: raw cells of that row
function applyRevisionBlocks(items, rows, groups, options = {}) {
  const dateOrder = options.date_order || 'DMY';

  for (const item of items) {
    const source = rows[item.row_number - 1] || [];
    const warnings = [];
    const history = [];

    for (const group of groups) {
      const raw = {
        sub: pickColumn(source, group.columns.submitted),
        sulTr: pickColumn(source, group.columns.transmittal),
        ret: pickColumn(source, group.columns.returned),
        custTr: pickColumn(source, group.columns.customerTransmittal),
        code: pickColumn(source, group.columns.approval),
      };
      const { entry, repaired } = repairBlock(raw, dateOrder);
      const revisionDate = dateValue(pickColumn(source, group.columns.revisionDate), dateOrder);
      // a block without its own revision date: the revision was issued the day it was submitted
      const full = Object.assign({ revision_code: group.code, revision_date: revisionDate || entry.submitted_date || null, group_order: group.order }, entry);
      if (!entryHasData(full)) continue;
      if (repaired) warnings.push('Rev ' + group.code + ': cells were in the wrong columns and were re-sorted');
      if (entry.submitted_date && entry.customer_returned_date && entry.customer_returned_date < entry.submitted_date) {
        warnings.push('Rev ' + group.code + ': customer return date is before the submission date');
      }
      history.push(full);
    }

    // ---- current revision: the sheet's value can be stale ("A" while Rev C was already returned)
    const sheetCode = validRevisionCode(item.revision_code);
    item.sheet_revision_code = sheetCode || null;
    const order = new Map(groups.map((g) => [g.code, g.order]));
    const latest = history.length ? history.reduce((a, b) => (b.group_order > a.group_order ? b : a)) : null;

    let current = sheetCode;
    if (latest) {
      const sheetOrder = order.has(sheetCode) ? order.get(sheetCode) : -1;
      if (!sheetCode || sheetOrder < latest.group_order) {
        current = latest.revision_code;
        if (sheetCode && sheetCode !== current) warnings.push('Sheet says current revision ' + sheetCode + ' but Rev ' + current + ' already has submission/return data - using ' + current);
      }
    }
    item.revision_code = current || null;

    const currentEntry = history.find((h) => h.revision_code === item.revision_code) || null;
    item.current_entry = currentEntry;
    item.revision_history = history.map((h) => { const c = Object.assign({}, h); delete c.group_order; return c; });

    // row-level values describe the CURRENT revision (the summary columns of the sheet lag behind)
    if (currentEntry) {
      // the sheet's summary columns only describe the current revision when the sheet itself
      // names that revision; otherwise they still hold the OLD revision's values
      const summaryIsCurrent = !sheetCode || sheetCode === item.revision_code;
      item.transmittal_number = currentEntry.transmittal_number || (summaryIsCurrent ? item.transmittal_number : null) || null;
      item.customer_transmittal_number = currentEntry.customer_transmittal_number || (summaryIsCurrent ? item.customer_transmittal_number : null) || null;
      item.customer_returned_date = currentEntry.customer_returned_date || (summaryIsCurrent ? item.customer_returned_date : null) || null;
      item.approval_code = currentEntry.approval_code || (summaryIsCurrent ? item.approval_code : null) || null;
      if (/^adnoc/i.test(currentEntry.transmittal_number || '') && /^adnoc/i.test(currentEntry.customer_transmittal_number || '')) {
        warnings.push('Rev ' + item.revision_code + ': the Sulzer transmittal number looks like a customer number (' + currentEntry.transmittal_number + ')');
      }
    } else if (history.length) {
      // sheet names a revision that has no block data: the summary columns are not for the latest block
      item.transmittal_number = null; item.customer_transmittal_number = null; item.customer_returned_date = null; item.approval_code = null;
    }

    const submitted = history.map((h) => h.submitted_date).filter(Boolean).sort();
    if (submitted.length) item.first_actual_submission_date = submitted[0];
    if (!item.revision_date && currentEntry && (currentEntry.revision_date || currentEntry.submitted_date)) {
      item.revision_date = currentEntry.revision_date || currentEntry.submitted_date;
    }
    item.data_warnings = warnings;
  }
  return items;
}

// ----------------------------------------------------------------------
// people
// ----------------------------------------------------------------------

function cleanPerson(value) {
  let t = clean(value).replace(/[:;,]+$/, '').trim();
  if (!t) return '';
  if (t === t.toLowerCase() || t === t.toUpperCase()) t = t.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return t;
}

// "Prasad Garov" and "garov  prasad" are the same person
function personKey(value) {
  return norm(value).split(' ').filter(Boolean).sort().join(' ');
}

// ----------------------------------------------------------------------
// custom fields: any MDR column / cover-page label that is not a built-in field
// ----------------------------------------------------------------------

// "Purchase Order No. (*)" -> "purchase_order_no"
function slugify(text) {
  return norm(String(text || '').replace(/\(\*\)|\*/g, ' ')).replace(/ /g, '_').slice(0, 48);
}

const SYNONYMS = { purchase: 'po', order: '', number: 'no', num: 'no', nr: 'no', document: 'doc', documents: 'doc', contractor: 'contr', rev: 'rev', revision: 'rev' };

// words of a slug after synonyms: "purchase_order_no" -> ["po","no"], "po_number" -> ["po","no"]
function slugWords(slug) {
  return String(slug || '').split('_').filter(Boolean)
    .map((w) => (w in SYNONYMS ? SYNONYMS[w] : w))
    .filter(Boolean);
}

// find the value for a wanted key in a { slug: value } object: exact, then same words, then contained words
function lookupCustom(custom, wanted) {
  if (!custom || !wanted) return undefined;
  if (Object.prototype.hasOwnProperty.call(custom, wanted)) return custom[wanted];
  const w = slugWords(wanted);
  if (!w.length) return undefined;
  const keys = Object.keys(custom);
  for (const k of keys) {
    const kw = slugWords(k);
    if (kw.length === w.length && kw.every((x, i) => x === w[i])) return custom[k];
  }
  for (const k of keys) {
    const kw = slugWords(k);
    if (w.length >= 2 && w.every((x) => kw.includes(x))) return custom[k];
  }
  return undefined;
}

module.exports = {
  slugify, slugWords, lookupCustom,
  clean, norm, dateValue, validRevisionCode, revisionToken, classifyColumn, buildRevisionGroups,
  firstGroupColumn, repairBlock, applyRevisionBlocks, cleanPerson, personKey, normalizeCode, nextRevisionCode,
};
