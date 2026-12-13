-- +goose Up
ALTER TABLE books ADD COLUMN change_version INTEGER NOT NULL DEFAULT 1 CHECK (change_version > 0);
UPDATE books SET change_version = MAX(revision, 1);

-- +goose Down
ALTER TABLE books DROP COLUMN change_version;
