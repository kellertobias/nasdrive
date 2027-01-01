-- Preserve the Photos asset subtype even if the embedded metadata is re-read.
ALTER TABLE photo_library ADD COLUMN screenshot BIGINT NOT NULL DEFAULT 0;
