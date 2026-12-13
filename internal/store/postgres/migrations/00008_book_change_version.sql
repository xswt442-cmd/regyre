-- +goose Up
ALTER TABLE books ADD COLUMN change_version bigint NOT NULL DEFAULT 1 CHECK (change_version > 0);
UPDATE books SET change_version = GREATEST(revision, 1);

-- +goose Down
ALTER TABLE books DROP COLUMN change_version;
