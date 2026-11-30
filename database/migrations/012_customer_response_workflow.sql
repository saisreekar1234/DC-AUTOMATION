-- ============================================================
-- 012 CUSTOMER RESPONSE WORKFLOW
-- Adds revision matching and customer response processing
-- fields required by the current backend workflow.
-- ============================================================

ALTER TABLE customer_transmittal_items
    ADD COLUMN IF NOT EXISTS internal_revision VARCHAR(50),
    ADD COLUMN IF NOT EXISTS revision_match_status VARCHAR(50),
    ADD COLUMN IF NOT EXISTS revision_verified_at TIMESTAMP,
    ADD COLUMN IF NOT EXISTS response_processed BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS response_processed_at TIMESTAMP,
    ADD COLUMN IF NOT EXISTS response_action VARCHAR(100),
    ADD COLUMN IF NOT EXISTS response_processing_error TEXT,
    ADD COLUMN IF NOT EXISTS document_match_status VARCHAR(50);