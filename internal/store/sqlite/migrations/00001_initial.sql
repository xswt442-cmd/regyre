-- +goose Up
CREATE TABLE books (
    id TEXT PRIMARY KEY CHECK (length(id) = 36),
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    baseline_branch_id TEXT NOT NULL CHECK (length(baseline_branch_id) = 36),
    latest_append_branch_id TEXT CHECK (latest_append_branch_id IS NULL OR length(latest_append_branch_id) = 36),
    latest_append_event_id TEXT CHECK (latest_append_event_id IS NULL OR length(latest_append_event_id) = 36),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    CHECK (
        (latest_append_branch_id IS NULL AND latest_append_event_id IS NULL)
        OR (latest_append_branch_id IS NOT NULL AND latest_append_event_id IS NOT NULL)
    ),
    FOREIGN KEY (baseline_branch_id, id)
        REFERENCES branches (id, book_id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (latest_append_branch_id, id)
        REFERENCES branches (id, book_id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (latest_append_event_id)
        REFERENCES events (id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE branches (
    id TEXT PRIMARY KEY CHECK (length(id) = 36),
    book_id TEXT NOT NULL REFERENCES books (id),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    head_event_id TEXT CHECK (head_event_id IS NULL OR length(head_event_id) = 36),
    baseline INTEGER NOT NULL DEFAULT 0 CHECK (baseline IN (0, 1)),
    parent_branch_id TEXT CHECK (parent_branch_id IS NULL OR length(parent_branch_id) = 36),
    fork_event_id TEXT CHECK (fork_event_id IS NULL OR length(fork_event_id) = 36),
    hypothesis TEXT NOT NULL DEFAULT '',
    UNIQUE (id, book_id),
    CHECK (
        (baseline = 1 AND parent_branch_id IS NULL AND fork_event_id IS NULL AND length(trim(hypothesis)) = 0)
        OR (baseline = 0 AND parent_branch_id IS NOT NULL AND fork_event_id IS NOT NULL AND length(trim(hypothesis)) > 0)
    ),
    FOREIGN KEY (parent_branch_id, book_id)
        REFERENCES branches (id, book_id),
    FOREIGN KEY (fork_event_id)
        REFERENCES events (id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (head_event_id)
        REFERENCES events (id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE UNIQUE INDEX branches_one_baseline_per_book
    ON branches (book_id)
    WHERE baseline = 1;

CREATE TABLE events (
    id TEXT PRIMARY KEY CHECK (length(id) = 36),
    branch_id TEXT NOT NULL REFERENCES branches (id),
    predecessor_id TEXT REFERENCES events (id),
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    body TEXT NOT NULL CHECK (length(trim(body)) > 0),
    display_time TEXT,
    event_kind TEXT NOT NULL CHECK (event_kind IN ('baseline', 'speculation')),
    created_at TEXT NOT NULL,
    CHECK (predecessor_id IS NULL OR predecessor_id <> id)
);

CREATE INDEX events_branch_id_idx ON events (branch_id);
CREATE INDEX events_predecessor_id_idx ON events (predecessor_id);

CREATE TABLE event_sources (
    event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    label TEXT NOT NULL CHECK (length(trim(label)) > 0),
    url TEXT,
    PRIMARY KEY (event_id, position)
);

CREATE TABLE causal_edges (
    source_event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    target_event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    explanation TEXT NOT NULL CHECK (length(trim(explanation)) > 0),
    PRIMARY KEY (source_event_id, target_event_id),
    CHECK (source_event_id <> target_event_id)
);

CREATE INDEX causal_edges_target_idx ON causal_edges (target_event_id);

CREATE TABLE append_operations (
    branch_id TEXT NOT NULL REFERENCES branches (id),
    operation_id TEXT NOT NULL CHECK (length(trim(operation_id)) > 0),
    request_payload TEXT NOT NULL,
    event_id TEXT NOT NULL REFERENCES events (id),
    result TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (branch_id, operation_id)
);

-- +goose Down
DROP TABLE append_operations;
DROP TABLE causal_edges;
DROP TABLE event_sources;
DROP TABLE events;
DROP INDEX branches_one_baseline_per_book;
DROP TABLE branches;
DROP TABLE books;
