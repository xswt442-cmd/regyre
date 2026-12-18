-- +goose Up
ALTER TABLE branches DROP CONSTRAINT branches_fork_fields_check;
ALTER TABLE branches
    ADD CONSTRAINT branches_lineage_hypothesis_check
    CHECK (
        (baseline AND parent_branch_id IS NULL AND fork_event_id IS NULL AND length(btrim(hypothesis)) = 0)
        OR (NOT baseline AND parent_branch_id IS NOT NULL AND fork_event_id IS NOT NULL AND length(btrim(hypothesis)) > 0)
    );

ALTER TABLE events
    ADD CONSTRAINT events_predecessor_not_self_check
    CHECK (predecessor_id IS NULL OR predecessor_id <> id);

-- +goose Down
ALTER TABLE events DROP CONSTRAINT events_predecessor_not_self_check;

ALTER TABLE branches DROP CONSTRAINT branches_lineage_hypothesis_check;
ALTER TABLE branches
    ADD CONSTRAINT branches_fork_fields_check
    CHECK (
        (parent_branch_id IS NULL AND fork_event_id IS NULL)
        OR (parent_branch_id IS NOT NULL AND fork_event_id IS NOT NULL)
    );
