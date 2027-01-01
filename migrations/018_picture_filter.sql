-- A view preference belongs to the viewer, even in a shared library.
ALTER TABLE users ADD COLUMN hidden_picture_kinds TEXT NOT NULL DEFAULT '[]';
