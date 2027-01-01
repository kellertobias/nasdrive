-- Only a committed import authorizes cleanup. Pre-upgrade receipts were
-- written for failures too, so leave their destination unknown.
ALTER TABLE picture_inbox ADD COLUMN imported_path TEXT;
