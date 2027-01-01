ALTER TABLE photo_library ADD COLUMN kind_override TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN content_labels TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN next_analysis BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS picture_analysis_queue ON photo_library(owner_id,root_key,deleted_at,next_analysis);
ALTER TABLE photo_faces ADD COLUMN key_face BIGINT NOT NULL DEFAULT 0;
