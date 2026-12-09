ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS first_planned_submission_date DATE,
  ADD COLUMN IF NOT EXISTS first_actual_submission_date DATE,
  ADD COLUMN IF NOT EXISTS contractual_due_date DATE;
ALTER TABLE revisions
  ADD COLUMN IF NOT EXISTS submitted_date DATE,
  ADD COLUMN IF NOT EXISTS customer_returned_date DATE,
  ADD COLUMN IF NOT EXISTS transmittal_number VARCHAR(255),
  ADD COLUMN IF NOT EXISTS customer_transmittal_number VARCHAR(255),
  ADD COLUMN IF NOT EXISTS approval_code VARCHAR(100);
CREATE INDEX IF NOT EXISTS idx_documents_due_date ON documents(contractual_due_date);
CREATE INDEX IF NOT EXISTS idx_revisions_submitted_date ON revisions(submitted_date);
