/**
 * Safely reconcile migration 011 when its signature-workflow schema already
 * exists but the schema_migrations row is missing.
 *
 * The UNIQUE constraint in migration 011 has a long identifier. PostgreSQL
 * truncates identifiers to 63 bytes, so this script verifies the UNIQUE
 * constraint by its ordered column definition rather than its full name.
 *
 * This script does not create, alter, truncate, or drop business tables.
 * It records migration history only after all schema checks pass.
 *
 * Run from the backend directory:
 *   node scripts/reconcile_011_signature_workflow.js
 *
 * Or, from backend/scripts:
 *   node reconcile_011_signature_workflow.js
 */
const pool = require("../src/config/database");

const REQUIRED_COLUMNS = {
  project_signature_steps: [
    "id",
    "project_signature_rule_id",
    "step_order",
    "signature_role",
    "assigned_user_id",
    "is_required",
    "created_at",
    "updated_at",
  ],
  user_signatures: [
    "id",
    "user_id",
    "signature_file_path",
    "signature_file_name",
    "is_active",
    "uploaded_at",
    "created_at",
  ],
  document_signatures: [
    "id",
    "document_id",
    "revision_id",
    "signature_role",
    "signature_required",
    "signature_status",
    "signed_by",
    "signed_at",
    "source",
    "created_at",
    "updated_at",
    "signature_id",
  ],
};

// Named primary-key and foreign-key constraints created by migration 011.
const REQUIRED_NAMED_CONSTRAINTS = {
  project_signature_steps: [
    "project_signature_steps_pkey",
    "project_signature_steps_project_signature_rule_id_fkey",
    "project_signature_steps_assigned_user_id_fkey",
  ],
  user_signatures: [
    "user_signatures_pkey",
    "user_signatures_user_id_fkey",
  ],
  document_signatures: [
    "document_signatures_pkey",
    "document_signatures_document_id_fkey",
    "document_signatures_revision_id_fkey",
    "document_signatures_signature_id_fkey",
    "document_signatures_signed_by_fkey",
  ],
};

// Verify the UNIQUE key by ordered columns, not by its possibly truncated name.
const REQUIRED_UNIQUE_KEYS = {
  project_signature_steps: [["project_signature_rule_id", "step_order"]],
};

async function main() {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const migrationTable = await client.query(
      "SELECT to_regclass('public.schema_migrations') AS table_name"
    );
    if (!migrationTable.rows[0].table_name) {
      throw new Error(
        "schema_migrations does not exist. Run node scripts/migrate.js once to initialise migration tracking."
      );
    }

    const parent = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'project_signature_rules'`
    );
    const parentColumns = new Set(parent.rows.map((row) => row.column_name));
    for (const column of ["id", "project_id", "signature_required", "signature_mode"]) {
      if (!parentColumns.has(column)) {
        throw new Error(
          `Cannot reconcile 011: project_signature_rules.${column} is missing.`
        );
      }
    }

    for (const [table, expectedColumns] of Object.entries(REQUIRED_COLUMNS)) {
      const columnResult = await client.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1`,
        [table]
      );
      const actualColumns = new Set(columnResult.rows.map((row) => row.column_name));
      const missingColumns = expectedColumns.filter((column) => !actualColumns.has(column));
      if (missingColumns.length) {
        throw new Error(
          `Cannot reconcile 011: ${table} is missing columns: ${missingColumns.join(", ")}`
        );
      }

      // conkey is expanded in ordinal order so composite UNIQUE keys are
      // checked against the exact ordered set of columns.
      const constraintResult = await client.query(
        `SELECT
           c.conname,
           c.contype,
           to_json(ARRAY(
             SELECT a.attname::text
             FROM unnest(c.conkey) WITH ORDINALITY AS key_column(attnum, ord)
             JOIN pg_attribute a
               ON a.attrelid = c.conrelid
              AND a.attnum = key_column.attnum
             ORDER BY key_column.ord
           )) AS columns_json
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = 'public' AND t.relname = $1`,
        [table]
      );

      const actualConstraints = new Set(
        constraintResult.rows.map((row) => row.conname)
      );
      const missingNamed = (REQUIRED_NAMED_CONSTRAINTS[table] || []).filter(
        (name) => !actualConstraints.has(name)
      );
      if (missingNamed.length) {
        throw new Error(
          `Cannot reconcile 011: ${table} is missing constraints: ${missingNamed.join(", ")}`
        );
      }

      const actualUniqueKeys = constraintResult.rows
        .filter((row) => row.contype === "u")
        // to_json() ensures PostgreSQL returns a JSON array, which node-postgres
        // parses into a real JavaScript array (rather than a name[] text value).
        .map((row) => Array.isArray(row.columns_json) ? row.columns_json : []);
      const missingUnique = (REQUIRED_UNIQUE_KEYS[table] || []).filter(
        (expectedKey) =>
          !actualUniqueKeys.some(
            (actualKey) => JSON.stringify(actualKey) === JSON.stringify(expectedKey)
          )
      );
      if (missingUnique.length) {
        const descriptions = missingUnique.map((key) => `(${key.join(", ")})`);
        throw new Error(
          `Cannot reconcile 011: ${table} is missing a UNIQUE constraint on ${descriptions.join(" and ")}.`
        );
      }

      console.log(`Verified ${table}: required columns and constraints exist.`);
    }

    await client.query(
      `INSERT INTO schema_migrations (migration_name)
       VALUES ($1)
       ON CONFLICT (migration_name) DO NOTHING`,
      ["011_signature_workflow.sql"]
    );

    await client.query("COMMIT");
    transactionStarted = false;
    console.log(
      "Migration 011 was safely recorded. No signature tables or business data were modified."
    );
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }
    console.error("Reconciliation stopped; no migration-history change was committed.");
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
