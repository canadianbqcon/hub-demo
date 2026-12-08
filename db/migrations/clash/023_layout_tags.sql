-- +migrate up
-- Layouts belong to no village (2026-11-17, "layouts should not be account tagged"): a layout fits any village at its
-- hall, and the old tag column cascaded, so removing a village would have deleted its layouts. Tags are a JSON array
-- of strings, "group:value" for the page's preset groups (shape, stars, spell, anti, use), bare text for his own.
CREATE TABLE layout_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    th_level   INTEGER NOT NULL,
    link       TEXT NOT NULL DEFAULT '',
    image_file TEXT NOT NULL DEFAULT '',
    notes      TEXT NOT NULL DEFAULT '',
    tags       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags) AND json_type(tags) = 'array'),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT;
INSERT INTO layout_new (id, th_level, link, image_file, notes, created_at)
    SELECT id, th_level, link, image_file, notes, created_at FROM layout;
DROP TABLE layout;
ALTER TABLE layout_new RENAME TO layout;

-- +migrate down
CREATE TABLE layout_old (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tag        TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    th_level   INTEGER NOT NULL,
    link       TEXT NOT NULL DEFAULT '',
    image_file TEXT NOT NULL DEFAULT '',
    notes      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT;
INSERT INTO layout_old (id, tag, th_level, link, image_file, notes, created_at)
    SELECT id, (SELECT tag FROM account ORDER BY position LIMIT 1), th_level, link, image_file, notes, created_at
    FROM layout WHERE EXISTS (SELECT 1 FROM account);
DROP TABLE layout;
ALTER TABLE layout_old RENAME TO layout;
