-- +goose Up
ALTER TABLE books
    ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'public'));

-- +goose Down
ALTER TABLE books DROP COLUMN visibility;
