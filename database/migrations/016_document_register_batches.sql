-- Register replacement with recoverable history.
-- Existing documents are assigned to a legacy backup batch; no rows are deleted.

CREATE TABLE IF NOT EXISTS document_register_batches (
  id BIGSERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_name TEXT NOT NULL,
  source_filename TEXT,
  worksheet_name TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'importing'
    CHECK (status IN ('importing', 'active', 'superseded', 'failed', 'archived')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ
);

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS register_batch_id BIGINT;

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS active_register_batch_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_register_batch_id_fkey'
  ) THEN
    ALTER TABLE documents
      ADD CONSTRAINT documents_register_batch_id_fkey
      FOREIGN KEY (register_batch_id) REFERENCES document_register_batches(id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_active_register_batch_id_fkey'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_active_register_batch_id_fkey
      FOREIGN KEY (active_register_batch_id) REFERENCES document_register_batches(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- Back up each project's current legacy register as a batch and make it active.
DO $$
DECLARE p RECORD;
DECLARE new_batch_id BIGINT;
BEGIN
  FOR p IN
    SELECT pr.id, pr.project_code, pr.project_name
      FROM projects pr
     WHERE EXISTS (SELECT 1 FROM documents d WHERE d.project_id = pr.id)
       AND pr.active_register_batch_id IS NULL
  LOOP
    INSERT INTO document_register_batches
      (project_id, batch_name, source_filename, status, total_rows, activated_at)
    SELECT p.id, 'Legacy register backup', 'Existing database records', 'active',
           COUNT(*)::INTEGER, NOW()
      FROM documents d WHERE d.project_id = p.id
    RETURNING id INTO new_batch_id;

    UPDATE documents
       SET register_batch_id = new_batch_id
     WHERE project_id = p.id AND register_batch_id IS NULL;

    UPDATE projects SET active_register_batch_id = new_batch_id WHERE id = p.id;
  END LOOP;
END $$;

-- Ensure the new import can contain the same document number as a superseded batch.
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_project_id_document_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_documents_project_batch_number
  ON documents(project_id, register_batch_id, document_number)
  WHERE register_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_register_batches_project_created
  ON document_register_batches(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_active_register
  ON documents(project_id, register_batch_id);

COMMENT ON TABLE document_register_batches IS
  'Versioned project document registers. Superseded batches are retained for restoration.';
