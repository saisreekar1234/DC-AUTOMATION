-- Project Manager assistant: settings, contacts, conversations, messages, meetings, technical facts.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS pm_settings (
  project_id        INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  autonomy          VARCHAR(20)  NOT NULL DEFAULT 'APPROVAL',      -- APPROVAL | AUTO_SCHEDULING
  company_name      VARCHAR(200) NOT NULL DEFAULT 'Sulzer Pumps Pvt Ltd',
  sender_name       VARCHAR(200),
  sender_email      VARCHAR(255),
  signature         TEXT,
  timezone          VARCHAR(60)  NOT NULL DEFAULT 'Asia/Kolkata',
  work_start_hour   INTEGER      NOT NULL DEFAULT 9,
  work_end_hour     INTEGER      NOT NULL DEFAULT 17,
  meeting_minutes   INTEGER      NOT NULL DEFAULT 45,
  meeting_link      TEXT,
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pm_contacts (
  id               SERIAL PRIMARY KEY,
  project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name             VARCHAR(200) NOT NULL,
  email            VARCHAR(255),
  whatsapp_number  VARCHAR(40),
  company          VARCHAR(200),
  role_title       VARCHAR(200),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pm_contacts_project ON pm_contacts(project_id);
CREATE INDEX IF NOT EXISTS idx_pm_contacts_whatsapp ON pm_contacts(whatsapp_number);

CREATE TABLE IF NOT EXISTS pm_conversations (
  id               SERIAL PRIMARY KEY,
  project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  contact_id       INTEGER REFERENCES pm_contacts(id) ON DELETE SET NULL,
  channel          VARCHAR(20) NOT NULL DEFAULT 'EMAIL',           -- EMAIL | WHATSAPP | NOTE
  subject          VARCHAR(300),
  status           VARCHAR(20) NOT NULL DEFAULT 'OPEN',            -- OPEN | CLOSED
  last_message_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pm_conversations_project ON pm_conversations(project_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS pm_messages (
  id                  SERIAL PRIMARY KEY,
  conversation_id     INTEGER NOT NULL REFERENCES pm_conversations(id) ON DELETE CASCADE,
  direction           VARCHAR(3)  NOT NULL,                        -- IN | OUT
  channel             VARCHAR(20) NOT NULL,
  body                TEXT NOT NULL,
  status              VARCHAR(20) NOT NULL,                        -- RECEIVED | DRAFT | SENT | FAILED | REJECTED
  ai_generated        BOOLEAN NOT NULL DEFAULT FALSE,
  needs_human         BOOLEAN NOT NULL DEFAULT FALSE,
  needs_human_reason  TEXT,
  grounding           JSONB,                                       -- which facts / documents the draft is based on
  external_id         TEXT,
  error_message       TEXT,
  created_by          INTEGER,
  approved_by         INTEGER,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pm_messages_conversation ON pm_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pm_messages_status ON pm_messages(status);

CREATE TABLE IF NOT EXISTS pm_meetings (
  id                SERIAL PRIMARY KEY,
  project_id        INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  contact_id        INTEGER REFERENCES pm_contacts(id) ON DELETE SET NULL,
  conversation_id   INTEGER REFERENCES pm_conversations(id) ON DELETE SET NULL,
  title             VARCHAR(300) NOT NULL,
  agenda            TEXT,
  topics            JSONB NOT NULL DEFAULT '[]'::jsonb,
  status            VARCHAR(20) NOT NULL DEFAULT 'PROPOSED',       -- PROPOSED | CONFIRMED | DECLINED | CANCELLED | COMPLETED
  proposed_slots    JSONB NOT NULL DEFAULT '[]'::jsonb,
  confirmed_start   TIMESTAMPTZ,
  confirmed_end     TIMESTAMPTZ,
  timezone          VARCHAR(60) NOT NULL DEFAULT 'Asia/Kolkata',
  meeting_link      TEXT,
  ics_uid           TEXT,
  created_by        INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pm_meetings_project ON pm_meetings(project_id, status);

-- the technical values the assistant may quote (seal, seal system, motor, pump, coupling ...)
CREATE TABLE IF NOT EXISTS pm_facts (
  id                  SERIAL PRIMARY KEY,
  project_id          INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  equipment_tag       VARCHAR(100) NOT NULL,
  category            VARCHAR(20)  NOT NULL,                       -- seal | seal_system | motor | pump | coupling | other
  fact_key            VARCHAR(150) NOT NULL,
  fact_value          VARCHAR(500) NOT NULL,
  unit                VARCHAR(40),
  source_document_id  INTEGER,
  source_note         TEXT,
  verified            BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by         INTEGER,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, equipment_tag, fact_key)
);
CREATE INDEX IF NOT EXISTS idx_pm_facts_project ON pm_facts(project_id, category);
