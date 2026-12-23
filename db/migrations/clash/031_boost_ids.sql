-- +migrate up
-- An Undo button keeps the ids of the windows its boost wrote. They were bare rowids, which SQLite hands out again
-- once a finished upgrade's windows are gone, so an old Undo could take off a newer potion. AUTOINCREMENT never reuses one.
CREATE TABLE speedup_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    upgrade_id INTEGER NOT NULL REFERENCES upgrade(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    extra      INTEGER NOT NULL CHECK (extra > 0),
    starts_at  TEXT NOT NULL,
    until      TEXT NOT NULL
) STRICT;
INSERT INTO speedup_new (id, upgrade_id, kind, extra, starts_at, until)
    SELECT rowid, upgrade_id, kind, extra, starts_at, until FROM speedup;
DROP TABLE speedup;
ALTER TABLE speedup_new RENAME TO speedup;
CREATE INDEX speedup_upgrade ON speedup(upgrade_id);
CREATE TABLE boost_window_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tag        TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    extra      INTEGER NOT NULL CHECK (extra > 0),
    starts_at  TEXT NOT NULL,
    until      TEXT NOT NULL
) STRICT;
INSERT INTO boost_window_new (id, tag, facility, kind, extra, starts_at, until)
    SELECT rowid, tag, facility, kind, extra, starts_at, until FROM boost_window;
DROP TABLE boost_window;
ALTER TABLE boost_window_new RENAME TO boost_window;
CREATE INDEX boost_window_fac ON boost_window(tag, facility, until);

-- +migrate down
CREATE TABLE speedup_old (
    upgrade_id INTEGER NOT NULL REFERENCES upgrade(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    extra      INTEGER NOT NULL CHECK (extra > 0),
    starts_at  TEXT NOT NULL,
    until      TEXT NOT NULL
) STRICT;
INSERT INTO speedup_old SELECT upgrade_id, kind, extra, starts_at, until FROM speedup;
DROP TABLE speedup;
ALTER TABLE speedup_old RENAME TO speedup;
CREATE INDEX speedup_upgrade ON speedup(upgrade_id);
CREATE TABLE boost_window_old (
    tag        TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    extra      INTEGER NOT NULL CHECK (extra > 0),
    starts_at  TEXT NOT NULL,
    until      TEXT NOT NULL
) STRICT;
INSERT INTO boost_window_old SELECT tag, facility, kind, extra, starts_at, until FROM boost_window;
DROP TABLE boost_window;
ALTER TABLE boost_window_old RENAME TO boost_window;
CREATE INDEX boost_window_fac ON boost_window(tag, facility, until);
