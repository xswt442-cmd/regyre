-- +goose Up
ALTER TABLE books ADD COLUMN baseline_branch_id uuid;

CREATE TABLE branches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    head_event_id uuid,
    baseline boolean NOT NULL DEFAULT false
);

CREATE TABLE events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    branch_id uuid NOT NULL REFERENCES branches(id),
    predecessor_id uuid REFERENCES events(id),
    title text NOT NULL CHECK (length(btrim(title)) > 0),
    body text NOT NULL CHECK (length(btrim(body)) > 0),
    display_time text,
    event_kind text NOT NULL CHECK (event_kind IN ('baseline')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE event_sources (
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    label text NOT NULL CHECK (length(btrim(label)) > 0),
    url text,
    PRIMARY KEY (event_id, position)
);

CREATE TABLE append_operations (
    branch_id uuid NOT NULL REFERENCES branches(id),
    operation_id text NOT NULL CHECK (length(btrim(operation_id)) > 0),
    request_payload jsonb NOT NULL CHECK (jsonb_typeof(request_payload) = 'object'),
    event_id uuid NOT NULL UNIQUE REFERENCES events(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, operation_id)
);

ALTER TABLE branches
    ADD CONSTRAINT branches_book_id_id_key
    UNIQUE (book_id, id);

ALTER TABLE branches
    ADD CONSTRAINT branches_head_event_id_fkey
    FOREIGN KEY (head_event_id) REFERENCES events(id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE UNIQUE INDEX branches_one_baseline_per_book
    ON branches (book_id)
    WHERE baseline;

CREATE INDEX branches_book_id_idx ON branches (book_id);
CREATE INDEX events_branch_id_idx ON events (branch_id);
CREATE INDEX events_predecessor_id_idx ON events (predecessor_id);

INSERT INTO branches (book_id, name, baseline)
SELECT id, 'Baseline', true
FROM books;

UPDATE books
SET baseline_branch_id = branch.id
FROM branches AS branch
WHERE branch.book_id = books.id AND branch.baseline;

ALTER TABLE books ALTER COLUMN baseline_branch_id SET NOT NULL;

ALTER TABLE books
    ADD CONSTRAINT books_id_baseline_branch_fkey
    FOREIGN KEY (id, baseline_branch_id) REFERENCES branches(book_id, id)
    DEFERRABLE INITIALLY DEFERRED;

-- +goose Down
ALTER TABLE books DROP CONSTRAINT books_id_baseline_branch_fkey;
ALTER TABLE branches DROP CONSTRAINT branches_head_event_id_fkey;

DROP TABLE append_operations;
DROP TABLE event_sources;
DROP TABLE events;
DROP TABLE branches;

ALTER TABLE books DROP COLUMN baseline_branch_id;
