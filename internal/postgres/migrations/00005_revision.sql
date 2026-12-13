-- +goose Up
ALTER TABLE books ADD COLUMN revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0);

-- +goose Down
ALTER TABLE books DROP COLUMN revision;
