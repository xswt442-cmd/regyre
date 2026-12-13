-- +goose Up
CREATE TABLE IF NOT EXISTS owner_session_state (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    epoch bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO owner_session_state (id, epoch) VALUES (1, 1) ON CONFLICT DO NOTHING;

-- +goose Down
DROP TABLE IF EXISTS owner_session_state;
