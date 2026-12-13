-- +goose Up
CREATE INDEX branches_book_idx ON branches (book_id);
CREATE INDEX branches_parent_idx ON branches (parent_branch_id);
CREATE INDEX branches_fork_event_idx ON branches (fork_event_id);

-- +goose Down
DROP INDEX branches_fork_event_idx;
DROP INDEX branches_parent_idx;
DROP INDEX branches_book_idx;
