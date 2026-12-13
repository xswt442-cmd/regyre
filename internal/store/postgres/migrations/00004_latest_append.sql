-- +goose Up
ALTER TABLE events
    ADD CONSTRAINT events_branch_id_id_key
    UNIQUE (branch_id, id);

ALTER TABLE books
    ADD COLUMN latest_append_branch_id uuid,
    ADD COLUMN latest_append_event_id uuid;

ALTER TABLE books
    ADD CONSTRAINT books_latest_append_pair_check
    CHECK (
        (latest_append_branch_id IS NULL AND latest_append_event_id IS NULL)
        OR (latest_append_branch_id IS NOT NULL AND latest_append_event_id IS NOT NULL)
    );

ALTER TABLE books
    ADD CONSTRAINT books_id_latest_append_branch_fkey
    FOREIGN KEY (id, latest_append_branch_id)
    REFERENCES branches (book_id, id)
    DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE books
    ADD CONSTRAINT books_latest_append_event_fkey
    FOREIGN KEY (latest_append_branch_id, latest_append_event_id)
    REFERENCES events (branch_id, id)
    DEFERRABLE INITIALLY DEFERRED;

-- Historical append operations do not retain a provable cross-branch commit order.
-- Backfill only when exactly one branch has ever written events. Its current head is
-- then the latest successful append. Books with multiple writing branches stay NULL.
WITH proven_latest_append AS (
    SELECT
        branch.book_id,
        (array_agg(branch.id))[1] AS branch_id,
        (array_agg(branch.head_event_id))[1] AS event_id
    FROM branches AS branch
    WHERE branch.head_event_id IS NOT NULL
      AND EXISTS (
          SELECT 1
          FROM events AS event
          WHERE event.branch_id = branch.id
      )
    GROUP BY branch.book_id
    HAVING count(*) = 1
)
UPDATE books AS book
SET
    latest_append_branch_id = proven.branch_id,
    latest_append_event_id = proven.event_id
FROM proven_latest_append AS proven
WHERE book.id = proven.book_id;

-- +goose Down
ALTER TABLE books DROP CONSTRAINT books_latest_append_event_fkey;
ALTER TABLE books DROP CONSTRAINT books_id_latest_append_branch_fkey;
ALTER TABLE books DROP CONSTRAINT books_latest_append_pair_check;

ALTER TABLE books
    DROP COLUMN latest_append_event_id,
    DROP COLUMN latest_append_branch_id;

ALTER TABLE events DROP CONSTRAINT events_branch_id_id_key;
