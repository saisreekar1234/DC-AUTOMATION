-- Document responsibility assignment and 14-day submission reminders.
-- users.id and documents.id are SERIAL/INTEGER in the supplied project schema.

CREATE TABLE IF NOT EXISTS document_responsibility_assignments (
  id BIGSERIAL PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  responsible_user_id INTEGER NOT NULL REFERENCES users(id),
  assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reminder_sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One current assignment per document; older assignments remain as history.
CREATE UNIQUE INDEX IF NOT EXISTS uq_document_active_responsibility
  ON document_responsibility_assignments(document_id)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_responsibility_reminder_due
  ON document_responsibility_assignments(assigned_at)
  WHERE is_active = TRUE AND reminder_sent_at IS NULL AND completed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_responsibility_user_active
  ON document_responsibility_assignments(responsible_user_id, is_active);

-- Fast access to the assignment currently displayed on the register.
COMMENT ON TABLE document_responsibility_assignments IS
  'Assignment history for document owners. Day-13 reminders are sent 12 calendar days after assigned_at; day-14 deadline is 13 calendar days after assigned_at.';
