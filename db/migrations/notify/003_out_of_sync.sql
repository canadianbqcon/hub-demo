-- +migrate up
-- One row per thing whose last Google Calendar change failed, cleared when the
-- same thing next goes through (hub/notify/out_of_sync.py). Apart from the bell
-- because clearing a bell row leaves a tombstone that would hide a live problem.
-- key is trip:<id>, activity:<id>, task:<task_key> or event:<event id>; name is
-- set only for an event, whose own row is deleted. detail is Google's own words.
CREATE TABLE IF NOT EXISTS out_of_sync (
    key         TEXT PRIMARY KEY,
    name        TEXT NOT NULL DEFAULT '',
    code        TEXT NOT NULL,
    detail      TEXT NOT NULL DEFAULT '',
    first_at    TEXT NOT NULL,
    last_at     TEXT NOT NULL
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS out_of_sync;
