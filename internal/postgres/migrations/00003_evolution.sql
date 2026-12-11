-- +goose Up
ALTER TABLE branches
    ADD COLUMN parent_branch_id uuid,
    ADD COLUMN fork_event_id uuid,
    ADD COLUMN hypothesis text NOT NULL DEFAULT '';

ALTER TABLE branches
    ADD CONSTRAINT branches_parent_branch_book_fkey
    FOREIGN KEY (book_id, parent_branch_id)
    REFERENCES branches (book_id, id)
    DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE branches
    ADD CONSTRAINT branches_fork_event_id_fkey
    FOREIGN KEY (fork_event_id)
    REFERENCES events (id)
    DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE branches
    ADD CONSTRAINT branches_fork_fields_check
    CHECK (
        (parent_branch_id IS NULL AND fork_event_id IS NULL)
        OR (parent_branch_id IS NOT NULL AND fork_event_id IS NOT NULL)
    );

CREATE INDEX branches_parent_branch_id_idx ON branches (parent_branch_id);
CREATE INDEX branches_fork_event_id_idx ON branches (fork_event_id);

ALTER TABLE events DROP CONSTRAINT events_event_kind_check;
ALTER TABLE events
    ADD CONSTRAINT events_event_kind_check
    CHECK (event_kind IN ('baseline', 'speculation'));

CREATE TABLE causal_edges (
    source_event_id uuid NOT NULL REFERENCES events(id),
    target_event_id uuid NOT NULL REFERENCES events(id),
    explanation text NOT NULL CHECK (length(btrim(explanation)) > 0),
    PRIMARY KEY (source_event_id, target_event_id),
    CHECK (source_event_id <> target_event_id)
);

CREATE INDEX causal_edges_target_event_id_idx ON causal_edges (target_event_id);

ALTER TABLE append_operations ADD COLUMN result jsonb;
ALTER TABLE append_operations
    ADD CONSTRAINT append_operations_result_object_check
    CHECK (result IS NULL OR jsonb_typeof(result) = 'object');

-- +goose Down
ALTER TABLE append_operations
    DROP CONSTRAINT append_operations_result_object_check;
ALTER TABLE append_operations DROP COLUMN result;

DROP TABLE causal_edges;

ALTER TABLE events DROP CONSTRAINT events_event_kind_check;
ALTER TABLE events
    ADD CONSTRAINT events_event_kind_check
    CHECK (event_kind IN ('baseline'));

ALTER TABLE branches DROP CONSTRAINT branches_fork_fields_check;
ALTER TABLE branches DROP CONSTRAINT branches_fork_event_id_fkey;
ALTER TABLE branches DROP CONSTRAINT branches_parent_branch_book_fkey;

ALTER TABLE branches
    DROP COLUMN hypothesis,
    DROP COLUMN fork_event_id,
    DROP COLUMN parent_branch_id;
