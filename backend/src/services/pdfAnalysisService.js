const fs = require("fs");
const { spawnSync } = require("child_process");

function cleanReference(value) {
  return String(value || "")
    .replace(/\s*([/-])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function normaliseIdentifier(value) {
  return String(value || "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

async function extractPdfText(filePath) {
  const pdfBuffer = fs.readFileSync(filePath);

  // Load pdf-parse only when a PDF is actually analysed. This prevents an
  // optional native canvas binding problem from stopping the entire API boot.
  try {
    const { PDFParse } = require("pdf-parse");
    const parser = new PDFParse({ data: pdfBuffer });
    try {
      const result = await parser.getText();
      return { text: result.text || "", pages: result.total || 0 };
    } finally {
      await parser.destroy();
    }
  } catch (pdfParseError) {
    // Poppler is a useful server-side fallback when the optional PDF.js canvas
    // native binding is unavailable. It is not required when pdf-parse works.
    const fallback = spawnSync("pdftotext", ["-layout", filePath, "-"], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    });
    if (!fallback.error && fallback.status === 0 && fallback.stdout.trim()) {
      return {
        text: fallback.stdout,
        pages: (fallback.stdout.match(/\f/g) || []).length || 1,
      };
    }

    const fallbackReason = fallback.error?.message || fallback.stderr || "pdftotext is not installed";
    const error = new Error(
      `Unable to extract PDF text. pdf-parse error: ${pdfParseError.message}. Fallback: ${fallbackReason}`
    );
    error.cause = pdfParseError;
    throw error;
  }
}

function extractTransmittalHeader(text) {
  const source = String(text || "");
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const customerLine = lines.find((line) =>
    /\b(CORPORATION|COMPANY|LIMITED|LTD\.?|INC\.?|LLC|PLC|GMBH|S\.A\.)\b/i.test(line)
  );

  const dateMatch = source.match(
    /\bDate\s*[:：]?\s*(\d{4}[\/-]\d{1,2}[\/-]\d{1,2}|\d{1,2}[\/-]\d{1,2}[\/-]\d{4})/i
  );
  const referenceMatch = source.match(
    /\bRef(?:erence)?\s*No\.?\s*[:：]?\s*([A-Z0-9][A-Z0-9\s./_-]*?)(?=\s+Sheet\s+No\.?|\s+Project\s*:|\r?\n|$)/i
  );
  const projectMatch = source.match(
    /\bProject\s*[:：]\s*([^\r\n]+)/i
  );
  const subjectMatch = source.match(
    /\bSubject\s*[:：]\s*([^\r\n]+)/i
  );

  let transmittalDate = dateMatch ? dateMatch[1].replace(/\//g, "-") : null;
  if (transmittalDate && /^\d{1,2}-\d{1,2}-\d{4}$/.test(transmittalDate)) {
    const [day, month, year] = transmittalDate.split("-");
    transmittalDate = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  return {
    customer_name: customerLine || null,
    project_name: projectMatch ? projectMatch[1].trim() : null,
    transmittal_date: transmittalDate,
    transmittal_reference: referenceMatch
      ? cleanReference(referenceMatch[1])
      : null,
    subject: subjectMatch ? subjectMatch[1].trim() : null,
  };
}

function splitPurposeEnding(value) {
  const standalone = String(value || "").trim().match(/^((?:\d+[A-Z]?|[A-Z]))\s+([A-Z0-9_-]{1,10})$/i);
  if (standalone) {
    return { description: "", quantity: standalone[1].trim(), purpose: standalone[2].toUpperCase() };
  }
  const match = String(value || "").match(/\s+((?:\d+[A-Z]?|[A-Z]))\s+([A-Z0-9_-]{1,10})\s*$/i);
  if (!match) return { description: String(value || "").trim(), quantity: null, purpose: null };
  return {
    description: String(value).slice(0, match.index).trim(),
    quantity: match[1].trim(),
    purpose: match[2].toUpperCase(),
  };
}

function extractDocumentRows(text) {
  const lines = String(text || "")
    .replace(/\u00a0/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/[\t ]+/g, " ").trim())
    .filter(Boolean);

  const rows = [];
  let current = null;
  let inTable = false;
  let pendingPrefix = null;

  function finishCurrent() {
    if (!current) return;
    const description = current.descriptionParts.join(" ")
      .replace(/\s+/g, " ")
      .replace(/^[|:;,\s]+|[|:;,\s]+$/g, "")
      .trim();
    if (current.document_number && current.revision && description && current.purpose_code) {
      rows.push({
        item_number: current.item_number,
        document_number: cleanReference(current.document_number),
        revision: current.revision.trim(),
        description,
        quantity_or_nature: current.quantity_or_nature || null,
        purpose_code: current.purpose_code,
        vendor_document_number: current.vendor_document_number || null,
      });
    }
    current = null;
  }

  for (const line of lines) {
    if (/^Document\s*\/\s*(?:Dwg|Drawing)\s+Nature/i.test(line) || /^PURPOSE\s*:/i.test(line) || /^Please acknowledge/i.test(line) || /^RECEIVED\s*:/i.test(line)) {
      finishCurrent();
      break;
    }

    if (/^Item\b/i.test(line) || /^No\s+Ref\.?\s*No/i.test(line) || /^Ref\.?\s*No\.?\s+Rev\b/i.test(line)) {
      inTable = true;
      continue;
    }

    if (!inTable && !/^\d{1,4}\s+\S+/.test(line)) continue;

    const start = line.match(/^\s*(\d{1,4})\s+((?=[A-Z0-9._/-]*\d)[A-Z0-9][A-Z0-9._/-]{2,})(?:\s+([A-Z0-9][A-Z0-9._/-]{0,9}))?\s*(.*)$/i);
    if (start) {
      finishCurrent();
      current = {
        item_number: Number(start[1]),
        document_number: start[2],
        revision: null,
        descriptionParts: [],
        quantity_or_nature: null,
        purpose_code: null,
        vendor_document_number: null,
      };

      if (pendingPrefix) {
        const prefix = pendingPrefix.match(/^(\d{1,3}|[A-Z]{1,2})\s+(.+)$/i);
        if (prefix) {
          current.revision = prefix[1];
          current.descriptionParts.push(prefix[2]);
        }
        pendingPrefix = null;
      }

      let remainder = start[4] || "";
      if (start[3] && /^(?:\d+[A-Z]?|[A-Z])$/i.test(start[3]) && /^\s*[A-Z0-9_-]{1,10}\s*$/.test(remainder)) {
        current.quantity_or_nature = start[3];
        current.purpose_code = remainder.trim().toUpperCase();
        remainder = "";
      } else if (start[3] && /^[A-Z0-9]{1,6}$/i.test(start[3])) {
        current.revision = current.revision || start[3];
      } else if (start[3]) {
        remainder = `${start[3]} ${remainder}`.trim();
      }

      if (remainder) {
        const ending = splitPurposeEnding(remainder);
        if (ending.purpose) {
          current.quantity_or_nature = ending.quantity;
          current.purpose_code = ending.purpose;
        }
        if (ending.description) current.descriptionParts.push(ending.description);
      }
      continue;
    }

    if (!current) continue;

    // Some PDF tables print the next row's revision/title above its item
    // number. Defer that wrapped line instead of attaching it to the prior row.
    if (current.purpose_code && /^(\d{1,3}|[A-Z]{1,2})\s+(.+)$/i.test(line) &&
        !/^(?:\d+[A-Z]?|[A-Z])\s+[A-Z0-9_-]{1,10}$/i.test(line)) {
      pendingPrefix = line;
      continue;
    }

    let continuation = line;
    if (!current.revision) {
      const revisionStart = continuation.match(/^(\d{1,3}|[A-Z]{1,2})\s+(.+)$/i);
      if (revisionStart && !/^(?:1E|2E|3E|A|C|I)$/i.test(revisionStart[1])) {
        current.revision = revisionStart[1];
        continuation = revisionStart[2];
      }
    }

    const ending = splitPurposeEnding(continuation);
    if (ending.purpose) {
      current.quantity_or_nature = ending.quantity;
      current.purpose_code = ending.purpose;
    }
    if (ending.description) current.descriptionParts.push(ending.description);
  }

  if (pendingPrefix && current) current.descriptionParts.push(pendingPrefix);
  finishCurrent();
  return rows;
}

module.exports = {
  extractPdfText,
  extractTransmittalHeader,
  extractDocumentRows,
  normaliseIdentifier,
};
