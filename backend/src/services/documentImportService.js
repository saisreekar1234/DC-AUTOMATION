const XLSX = require("xlsx");
const pool = require("../config/database");

function clean(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeHeader(value) {
  return clean(value)
    .toLowerCase()
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[.*()_*]/g, "")
    .trim();
}


function normalizePerson(value) {
  return clean(value)
    .toLocaleLowerCase("en-GB")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9@._ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// The VDRL sometimes stores a primary owner and a secondary note on
// separate lines. Only the first line is considered an assignment alias;
// slash/comma-separated multi-person entries are deliberately not guessed.
function responsiblePersonCandidates(value) {
  const raw = String(value || "");
  const firstLine = raw.split(/\r?\n/)[0];
  const candidate = normalizePerson(firstLine);
  return candidate ? [candidate] : [];
}

function isLotMetadata(value) {
  return /^(?:lot\s+\d+(?:\s*&\s*lot\s+\d+)?|common)$/i.test(clean(value));
}


function dateValue(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) {
      const month = String(parsed.m).padStart(2, "0");
      const day = String(parsed.d).padStart(2, "0");
      return `${parsed.y}-${month}-${day}`;
    }
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? null
    : parsed.toISOString().slice(0, 10);
}

function approvalStatus(code) {
  const value = String(code || "").toUpperCase();
  if (value.includes("SCF") || value.includes("CODE A")) return "APPROVED";
  if (value.includes("CODE B") || value.includes("CODE C")) return "COMMENTED";
  if (value.includes("CODE I")) return "INFORMATION";
  return null;
}

// Actual INTERNAL MDR layout: revision history is stored in A-H blocks.
// Column 51 ("CURRENT REVISION") is lot/package metadata, not a revision.
function buildRevisionHistory(row) {
  const blocks = {
    A: [58, 59, 60, 61, 62, 63, 64, 65, 66],
    B: [67, 68, 69, 70, 71, 72, 73, 74, 75],
    C: [76, 77, null, null, 78, null, 78, 79, 80],
    D: [81, 82, null, null, 83, null, 83, 84, 85],
    E: [86, 87, null, null, 88, null, 88, 89, 90],
    F: [91, 92, null, null, 93, null, 93, 94, 95],
    G: [96, 97, null, null, 98, null, 98, 99, 100],
    H: [101, 102, null, null, 103, null, 103, 104, 105],
  };

  return Object.entries(blocks).map(([code, columns]) => {
    const valueAt = (column) => column ? row[column - 1] : null;
    const submissionDate = dateValue(valueAt(columns[0]));
    const submissionTransmittal = clean(valueAt(columns[1]));
    const customerReceivedDate = dateValue(
      valueAt(columns[4]) || valueAt(columns[6])
    );
    const customerTransmittal = clean(valueAt(columns[7]));
    const approvalCode = clean(valueAt(columns[8]));
    const hasData = [
      submissionDate,
      submissionTransmittal,
      customerReceivedDate,
      customerTransmittal,
      approvalCode,
    ].some(Boolean);

    if (!hasData) return null;

    const status = approvalStatus(approvalCode);
    return {
      revision_code: code,
      revision_date: customerReceivedDate || submissionDate,
      submission_date: submissionDate,
      submission_transmittal: submissionTransmittal,
      customer_received_date: customerReceivedDate,
      customer_transmittal: customerTransmittal,
      approval_code: approvalCode,
      status,
      revision_stage: status === "APPROVED" ? "APPROVED" : "REVIEW",
    };
  }).filter(Boolean);
}

function findHeaderRow(rows) {
  const required = [
    "company feed document number",
    "sulzer docunt number",
    "document title",
    "revision number",
    "current status",
  ];

  let bestRow = -1;
  let bestScore = 0;

  for (let i = 0; i < Math.min(rows.length, 50); i++) {
    const headers = (rows[i] || []).map(normalizeHeader);
    let score = 0;

    for (const target of required) {
      if (
        headers.some(
          (h) => h === target || h.includes(target)
        )
      ) {
        score++;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestRow = i;
    }
  }

  if (bestScore < 3) {
    throw new Error(
      "Unable to identify the MDR header row. Please use the INTERNAL MDR sheet."
    );
  }

  return bestRow;
}

function findColumn(headers, aliases) {
  const normalized = headers.map(normalizeHeader);

  for (const alias of aliases) {
    const target = normalizeHeader(alias);
    const exact = normalized.findIndex((h) => h === target);
    if (exact >= 0) return exact;
  }

  for (const alias of aliases) {
    const target = normalizeHeader(alias);
    const partial = normalized.findIndex(
      (h) => h.includes(target) || target.includes(h)
    );
    if (partial >= 0) return partial;
  }

  return -1;
}

function cell(row, index) {
  return index >= 0 ? clean(row[index]) : "";
}

function cellPreserveLines(row, index) {
  if (index < 0 || row[index] === null || row[index] === undefined) return "";
  return String(row[index]).replace(/\u00a0/g, " ").trim();
}

function parseWorkbook(buffer) {
  const workbook = XLSX.read(buffer, {
    type: "buffer",
    cellDates: true,
    raw: true,
    WTF: false,
  });

  if (!workbook.SheetNames.length) {
    throw new Error("The Excel workbook contains no sheets.");
  }

  const sheetName =
    workbook.SheetNames.find(
      (name) => normalizeHeader(name) === "internal mdr"
    ) || workbook.SheetNames[0];

  const worksheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: "",
    raw: true,
  });

  const headerRowIndex = findHeaderRow(rows);
  const headers = rows[headerRowIndex] || [];

  const columns = {
    companyFeedDocumentNumber: findColumn(headers, [
      "COMPANY FEED DOCUMENT NUMBER",
      "Customer Document Number",
    ]),
    internalDocumentNumber: findColumn(headers, [
      "Sulzer Docunt Number",
      "Sulzer Document Number",
      "Saipem Document Number",
    ]),
    title: findColumn(headers, [
      "DOCUMENT TITLE",
      "Document Title",
    ]),
    vendorDocumentNumber: findColumn(headers, [
      "Supplier Document Number",
      "Vendor Document Number",
    ]),
    revision: findColumn(headers, [
      "Revision Number (*)",
      "Revision Number",
    ]),
    currentStatus: findColumn(headers, [
      "Current Status",
      "Current Document Status",
    ]),
    approvalCode: findColumn(headers, [
      "Approval Code",
    ]),
    reasonForIssue: findColumn(headers, [
      "Reason for Issue",
    ]),
    documentType: findColumn(headers, [
      "Document Type (*)",
      "Document Type",
    ]),
    discipline: findColumn(headers, [
      "Discipline (*)",
      "Discipline",
    ]),
    systemUnit: findColumn(headers, [
      "System/Unit (*)",
      "System Unit",
    ]),
    lineNumber: findColumn(headers, [
      "Sequence Number",
    ]),
    responsiblePerson: findColumn(headers, [
      "Responsible Person",
      "Responsible Person (*)",
      "Document Responsible Person",
    ]),
  };

  const parsedRows = [];

  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const row = rows[i] || [];

    const companyFeed = cell(
      row,
      columns.companyFeedDocumentNumber
    );
    const internalNumber = cell(
      row,
      columns.internalDocumentNumber
    );
    const title = cell(row, columns.title);
    const vendor = cell(
      row,
      columns.vendorDocumentNumber
    );
    const revision = cell(row, columns.revision);
    const currentStatus = cell(
      row,
      columns.currentStatus
    );

    if (!companyFeed && !internalNumber && !title) {
      continue;
    }

    const documentNumber =
      internalNumber || companyFeed;

    if (!documentNumber) {
      continue;
    }

    parsedRows.push({
      row_number: i + 1,
      document_number: documentNumber,
      title: title || "Untitled document",
      vendor_document_number: vendor || null,
      customer_document_number: companyFeed || null,
      document_type:
        cell(row, columns.documentType) || null,
      line_number:
        cell(row, columns.lineNumber) || null,
      revision_code: revision && !isLotMetadata(revision) ? revision : null,
      current_status: currentStatus || null,
      approval_code:
        cell(row, columns.approvalCode) || null,
      reason_for_issue:
        cell(row, columns.reasonForIssue) || null,
      discipline:
        cell(row, columns.discipline) || null,
      system_unit:
        cell(row, columns.systemUnit) || null,
      responsible_person:
        cell(row, columns.responsiblePerson) || null,
      revision_history: buildRevisionHistory(row),
    });
  }

  return {
    sheet_name: sheetName,
    header_row: headerRowIndex + 1,
    revision_source_header: headers[columns.revision] || null,
    responsible_person_source_header: headers[columns.responsiblePerson] || null,
    rows: parsedRows,
  };
}

function importedStage(currentStatus, approvalCode) {
  const value = `${currentStatus || ""} ${approvalCode || ""}`.toUpperCase();

  if (
    value.includes("APPROVED") ||
    value.includes("ISSUED FOR USE") ||
    value.includes("FINAL") ||
    value.includes("SCF")
  ) {
    return "APPROVED";
  }

  return "REVIEW";
}

function importedStatus(currentStatus, approvalCode) {
  return clean(currentStatus) || clean(approvalCode) || "Imported";
}

async function importRows(projectId, rows, userId) {
  const client = await pool.connect();

  const result = {
    created_documents: 0,
    updated_documents: 0,
    created_revisions: 0,
    unchanged_revisions: 0,
    skipped_rows: 0,
    errors: [],
    responsibility_assignments_created: 0,
    responsibility_names_unmatched: [],
  };

  try {
    await client.query("BEGIN");

    // Resolve Excel responsibility names only against active members of this project.
    const membersResult = await client.query(
      `SELECT u.id, u.name, u.email
         FROM project_members pm
         JOIN users u ON u.id = pm.user_id
        WHERE pm.project_id = $1 AND u.is_active = TRUE`,
      [projectId]
    );
    const memberByName = new Map();
    for (const member of membersResult.rows) {
      for (const key of [member.name, member.email]) {
        const normalized = normalizePerson(key);
        if (!normalized) continue;
        const matches = memberByName.get(normalized) || new Map();
        matches.set(String(member.id), member);
        memberByName.set(normalized, matches);
      }
    }
    const unmatched = new Map();

    for (const row of rows) {
      try {
        const existing = await client.query(
          `
          SELECT id, current_revision_id
          FROM documents
          WHERE project_id = $1
            AND document_number = $2
          LIMIT 1
          FOR UPDATE
          `,
          [projectId, row.document_number]
        );

        let document;

        if (existing.rows.length === 0) {
          const inserted = await client.query(
            `
            INSERT INTO documents (
              project_id,
              document_number,
              title,
              vendor_document_number,
              customer_document_number,
              document_type,
              line_number,
              responsible_person
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            RETURNING *
            `,
            [
              projectId,
              row.document_number,
              row.title,
              row.vendor_document_number,
              row.customer_document_number,
              row.document_type,
              row.line_number,
              row.responsible_person,
            ]
          );

          document = inserted.rows[0];
          result.created_documents++;
        } else {
          const updated = await client.query(
            `
            UPDATE documents
            SET
              title = $1,
              vendor_document_number = $2,
              customer_document_number = $3,
              document_type = $4,
              line_number = $5,
              responsible_person = COALESCE($6, responsible_person),
              updated_at = CURRENT_TIMESTAMP
            WHERE id = $7
            RETURNING *
            `,
            [
              row.title,
              row.vendor_document_number,
              row.customer_document_number,
              row.document_type,
              row.line_number,
              row.responsible_person,
              existing.rows[0].id,
            ]
          );

          document = updated.rows[0];
          result.updated_documents++;
        }

        // Keep the imported text for traceability. Create/change an assignment only
        // when the Excel person resolves unambiguously to an active project member.
        if (row.responsible_person) {
          const candidateKeys = responsiblePersonCandidates(row.responsible_person);
          const personMatches = new Map();
          for (const candidate of candidateKeys) {
            const matches = memberByName.get(candidate);
            if (matches) {
              for (const [id, member] of matches.entries()) personMatches.set(id, member);
            }
          }
          const matchedMember = personMatches.size === 1
            ? [...personMatches.values()][0]
            : null;
          if (!matchedMember) {
            const key = clean(row.responsible_person);
            unmatched.set(key, (unmatched.get(key) || 0) + 1);
          } else {
            await client.query(
              `INSERT INTO project_responsibles(project_id, user_id, is_active, updated_by_user_id)
               VALUES ($1, $2, TRUE, $3)
               ON CONFLICT(project_id, user_id) DO UPDATE
                 SET is_active = TRUE,
                     deactivated_at = NULL,
                     activated_at = CASE
                       WHEN project_responsibles.is_active = FALSE THEN NOW()
                       ELSE project_responsibles.activated_at
                     END,
                     updated_by_user_id = EXCLUDED.updated_by_user_id`,
              [projectId, matchedMember.id, userId || null]
            );
            const currentAssignment = await client.query(
              `SELECT responsible_user_id FROM document_responsibility_assignments
                WHERE document_id = $1 AND is_active = TRUE FOR UPDATE`,
              [document.id]
            );
            const currentUserId = currentAssignment.rows[0]?.responsible_user_id;
            if (String(currentUserId || "") !== String(matchedMember.id)) {
              await client.query(
                `UPDATE document_responsibility_assignments
                    SET is_active = FALSE
                  WHERE document_id = $1 AND is_active = TRUE`,
                [document.id]
              );
              await client.query(
                `INSERT INTO document_responsibility_assignments
                   (document_id, responsible_user_id, assigned_by_user_id, assigned_at)
                 VALUES ($1, $2, $3, NOW())`,
                [document.id, matchedMember.id, userId || null]
              );
              result.responsibility_assignments_created++;
            }
            await client.query(
              `UPDATE documents SET responsible_person = $2 WHERE id = $1`,
              [document.id, matchedMember.name]
            );
          }
        }

        // Import real A-H revision history blocks from the VDRL.
        // The current revision identifier comes from column 11
        // ("Revision Number (*)"), never column 51 ("CURRENT REVISION"),
        // which contains Lot/Package metadata in this workbook.
        const history = Array.isArray(row.revision_history)
          ? row.revision_history
          : [];
        const revisionsToImport = [...history];

        if (
          row.revision_code &&
          !isLotMetadata(row.revision_code) &&
          !revisionsToImport.some(
            (item) => String(item.revision_code).toUpperCase() ===
              String(row.revision_code).toUpperCase()
          )
        ) {
          revisionsToImport.push({
            revision_code: row.revision_code,
            revision_date: null,
            approval_code: row.approval_code || null,
            status: importedStatus(row.current_status, row.approval_code),
            revision_stage: importedStage(row.current_status, row.approval_code),
          });
        }

        for (const revisionItem of revisionsToImport) {
          if (!revisionItem.revision_code || isLotMetadata(revisionItem.revision_code)) {
            continue;
          }

          const existingRevision = await client.query(
            `SELECT id
               FROM revisions
              WHERE document_id = $1
                AND UPPER(BTRIM(revision_code)) = UPPER(BTRIM($2))
              ORDER BY sequence_order DESC, id DESC
              LIMIT 1`,
            [document.id, revisionItem.revision_code]
          );

          let revisionId;
          if (existingRevision.rowCount) {
            revisionId = existingRevision.rows[0].id;
            result.unchanged_revisions++;
          } else {
            const sequence = await client.query(
              `SELECT COALESCE(MAX(sequence_order), 0) + 1 AS next_sequence
                 FROM revisions
                WHERE document_id = $1
                  AND UPPER(BTRIM(COALESCE(revision_code, ''))) !~
                      '^(LOT[[:space:]]+[0-9]+([[:space:]]*&[[:space:]]*LOT[[:space:]]+[0-9]+)?|COMMON)$'`,
              [document.id]
            );

            const status = revisionItem.status ||
              importedStatus(row.current_status, row.approval_code);
            const stage = revisionItem.revision_stage ||
              (status === "APPROVED" ? "APPROVED" : "REVIEW");

            const insertedRevision = await client.query(
              `INSERT INTO revisions (
                 document_id,
                 revision_code,
                 sequence_order,
                 revision_stage,
                 stage,
                 issue_purpose,
                 status,
                 reason_for_issue,
                 revision_date,
                 created_by
               )
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
               RETURNING id`,
              [
                document.id,
                revisionItem.revision_code,
                Number(sequence.rows[0].next_sequence),
                stage,
                stage,
                revisionItem.submission_transmittal || row.reason_for_issue || "Imported from MDR",
                status,
                row.reason_for_issue || null,
                revisionItem.revision_date || revisionItem.submission_date || null,
                userId || null,
              ]
            );

            revisionId = insertedRevision.rows[0].id;
            result.created_revisions++;
          }

          // Keep the exact revision identifier from column 11 as current.
          if (
            row.revision_code &&
            String(revisionItem.revision_code).toUpperCase() ===
              String(row.revision_code).toUpperCase()
          ) {
            await client.query(
              `UPDATE documents
                  SET current_revision_id = $1,
                      updated_at = CURRENT_TIMESTAMP
                WHERE id = $2`,
              [revisionId, document.id]
            );
          }
        }

        // If the source current revision was not represented in the history
        // blocks, make sure it still exists and is the current revision.
        if (row.revision_code && !isLotMetadata(row.revision_code)) {
          const current = await client.query(
            `SELECT id
               FROM revisions
              WHERE document_id = $1
                AND UPPER(BTRIM(revision_code)) = UPPER(BTRIM($2))
              ORDER BY sequence_order DESC, id DESC
              LIMIT 1`,
            [document.id, row.revision_code]
          );

          if (current.rowCount) {
            await client.query(
              `UPDATE documents
                  SET current_revision_id = $1,
                      updated_at = CURRENT_TIMESTAMP
                WHERE id = $2`,
              [current.rows[0].id, document.id]
            );
          }
        }
      } catch (rowError) {
        result.skipped_rows++;
        result.errors.push({
          row_number: row.row_number,
          document_number: row.document_number,
          message: rowError.message,
        });
      }
    }

    result.responsibility_names_unmatched = [...unmatched.entries()].map(
      ([name, document_count]) => ({ name, document_count })
    );
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function importExcel(buffer, projectId, userId) {
  if (!buffer) {
    throw new Error("Excel file is required.");
  }

  const parsed = parseWorkbook(buffer);

  if (!parsed.rows.length) {
    throw new Error(
      "No document rows were found in the INTERNAL MDR sheet."
    );
  }

  return {
    sheet_name: parsed.sheet_name,
    header_row: parsed.header_row,
    revision_source_header: parsed.revision_source_header,
    responsible_person_source_header: parsed.responsible_person_source_header,
    total_rows: parsed.rows.length,
    ...(await importRows(projectId, parsed.rows, userId)),
  };
}

module.exports = {
  parseWorkbook,
  importExcel,
};
