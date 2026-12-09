-- Customer transmittal matching enrichment.
-- The external customer revision is retained separately from the
-- internal revision; no revision is changed automatically by analysis.

ALTER TABLE customer_transmittal_items
    ADD COLUMN IF NOT EXISTS extracted_title TEXT,
    ADD COLUMN IF NOT EXISTS extracted_vendor_document_number VARCHAR(255),
    ADD COLUMN IF NOT EXISTS document_match_method VARCHAR(50),
    ADD COLUMN IF NOT EXISTS document_match_score NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS suggested_document_id INTEGER
        REFERENCES documents(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_customer_transmittal_items_suggested_document
    ON customer_transmittal_items(suggested_document_id);

CREATE INDEX IF NOT EXISTS idx_customer_transmittal_items_revision_status
    ON customer_transmittal_items(revision_match_status);

CREATE INDEX IF NOT EXISTS idx_customer_transmittal_items_document_transmittal
    ON customer_transmittal_items(document_id, transmittal_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_customer_transmittals_project_uploaded
    ON customer_transmittals(project_id, uploaded_at DESC);
