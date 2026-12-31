CREATE TABLE IF NOT EXISTS photo_settings (
    owner_id TEXT PRIMARY KEY,
    root_key TEXT NOT NULL
);
ALTER TABLE photo_library ADD COLUMN original_name TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN captured TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN favorite BIGINT NOT NULL DEFAULT 0;
ALTER TABLE photo_library ADD COLUMN checksum TEXT NOT NULL DEFAULT '';
-- Migration 013 used YYYY/MM/DD/<sha256>.<extension> for registered originals.
UPDATE photo_library SET checksum=lower(substr(path,12,64)) WHERE checksum='' AND length(path)>=79;
CREATE INDEX IF NOT EXISTS photo_checksum ON photo_library(owner_id,root_key,checksum);
