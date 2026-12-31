-- Absence preserves pre-upgrade libraries until an administrator chooses a mode.
CREATE TABLE IF NOT EXISTS picture_policy (
    singleton INTEGER PRIMARY KEY,
    root_key TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS picture_catalogues (
    root_key TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS picture_sources (
    owner_id TEXT NOT NULL,
    root_key TEXT NOT NULL,
    source_root TEXT NOT NULL,
    source_path TEXT NOT NULL,
    PRIMARY KEY (owner_id,root_key,source_root,source_path)
);
