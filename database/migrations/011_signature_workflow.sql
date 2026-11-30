-- ============================================================
-- 011 SIGNATURE WORKFLOW
-- Adds signature workflow tables used by the cover-page system
-- ============================================================


-- ============================================================
-- 1. PROJECT SIGNATURE STEPS
-- ============================================================

CREATE TABLE project_signature_steps (
    id SERIAL PRIMARY KEY,

    project_signature_rule_id INTEGER NOT NULL,

    step_order INTEGER NOT NULL,

    signature_role VARCHAR(100) NOT NULL,

    assigned_user_id INTEGER,

    is_required BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT project_signature_steps_project_signature_rule_id_fkey
        FOREIGN KEY (project_signature_rule_id)
        REFERENCES project_signature_rules(id)
        ON DELETE CASCADE,

    CONSTRAINT project_signature_steps_assigned_user_id_fkey
        FOREIGN KEY (assigned_user_id)
        REFERENCES users(id)
        ON DELETE SET NULL,

    CONSTRAINT project_signature_steps_project_signature_rule_id_step_order_key
        UNIQUE (project_signature_rule_id, step_order)
);


-- ============================================================
-- 2. USER SIGNATURES
-- ============================================================

CREATE TABLE user_signatures (
    id SERIAL PRIMARY KEY,

    user_id INTEGER NOT NULL,

    signature_file_path TEXT NOT NULL,

    signature_file_name VARCHAR(255),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    uploaded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT user_signatures_user_id_fkey
        FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE
);


-- ============================================================
-- 3. DOCUMENT SIGNATURES
-- ============================================================

CREATE TABLE document_signatures (
    id SERIAL PRIMARY KEY,

    document_id INTEGER NOT NULL,

    revision_id INTEGER,

    signature_role VARCHAR(100) NOT NULL,

    signature_required BOOLEAN NOT NULL DEFAULT TRUE,

    signature_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',

    signed_by INTEGER,

    signed_at TIMESTAMP,

    source VARCHAR(100),

    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    signature_id INTEGER,

    CONSTRAINT document_signatures_document_id_fkey
        FOREIGN KEY (document_id)
        REFERENCES documents(id)
        ON DELETE CASCADE,

    CONSTRAINT document_signatures_revision_id_fkey
        FOREIGN KEY (revision_id)
        REFERENCES revisions(id)
        ON DELETE CASCADE,

    CONSTRAINT document_signatures_signature_id_fkey
        FOREIGN KEY (signature_id)
        REFERENCES user_signatures(id)
        ON DELETE SET NULL,

    CONSTRAINT document_signatures_signed_by_fkey
        FOREIGN KEY (signed_by)
        REFERENCES users(id)
        ON DELETE SET NULL
);