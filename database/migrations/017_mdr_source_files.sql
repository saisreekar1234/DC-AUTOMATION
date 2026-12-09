-- Keep the uploaded MDR workbook so it can be downloaded again later.
ALTER TABLE document_register_batches
  ADD COLUMN IF NOT EXISTS source_file_path TEXT,
  ADD COLUMN IF NOT EXISTS source_file_size BIGINT,
  ADD COLUMN IF NOT EXISTS source_file_mime TEXT;
