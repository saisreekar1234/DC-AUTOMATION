-- Project-scoped responsibility roster and bulk replacement audit.
-- Does not deactivate global users or alter project_members.
CREATE TABLE IF NOT EXISTS project_responsibles (
  id BIGSERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deactivated_at TIMESTAMPTZ,
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE(project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_project_responsibles_active
  ON project_responsibles(project_id, is_active);

CREATE TABLE IF NOT EXISTS project_responsibility_change_logs (
  id BIGSERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  old_user_id INTEGER NOT NULL REFERENCES users(id),
  new_user_id INTEGER NOT NULL REFERENCES users(id),
  changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  documents_transferred INTEGER NOT NULL DEFAULT 0
);
