ALTER TABLE photo_library ADD COLUMN deleted_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE photo_library ADD COLUMN device TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN metadata TEXT NOT NULL DEFAULT '';
ALTER TABLE photo_library ADD COLUMN face_scan BIGINT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS photo_faces (
  owner_id TEXT NOT NULL,
  root_key TEXT NOT NULL,
  path TEXT NOT NULL,
  face_id TEXT NOT NULL,
  person TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  bounds TEXT NOT NULL,
  embedding TEXT NOT NULL,
  PRIMARY KEY(owner_id,root_key,path,face_id)
);
CREATE INDEX IF NOT EXISTS photo_people ON photo_faces(owner_id,root_key,person);
