CREATE TABLE IF NOT EXISTS photo_library (
    owner_id TEXT NOT NULL,
    root_key TEXT NOT NULL,
    path TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (owner_id, root_key, path)
);
