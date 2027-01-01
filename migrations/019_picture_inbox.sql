-- Remember a drop independently of its catalogue entry. Removing a picture
-- must not cause an unchanged source to be imported again on the next scan.
CREATE TABLE IF NOT EXISTS picture_inbox (
    owner_id TEXT NOT NULL,
    root_key TEXT NOT NULL,
    source_name TEXT NOT NULL,
    file_stamp TEXT NOT NULL,
    PRIMARY KEY (owner_id, root_key, source_name)
);
