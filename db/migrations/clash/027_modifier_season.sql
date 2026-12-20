-- +migrate up
-- Gold Pass tiers last one season (2026-12-06 mark, "these should reset every month"). A season is a calendar month
-- that turns over at 08:00 UTC on the 1st, so season = the UTC month of (now - 8 h). Every write stamps it through the
-- default; reads ignore a row from an earlier season, which shows as blank (no pass) until he picks again.
CREATE TABLE modifier_new (
    tag       TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility  TEXT NOT NULL CHECK (facility IN ('builder', 'lab', 'pet_house')),
    tier      REAL CHECK (tier IS NULL OR (tier >= 0 AND tier <= 100)),
    season    TEXT NOT NULL DEFAULT (strftime('%Y-%m', 'now', '-8 hours')),
    PRIMARY KEY (tag, facility)
) STRICT;
INSERT INTO modifier_new (tag, facility, tier) SELECT tag, facility, tier FROM modifier;
DROP TABLE modifier;
ALTER TABLE modifier_new RENAME TO modifier;

-- +migrate down
CREATE TABLE modifier_old (
    tag       TEXT NOT NULL REFERENCES account(tag) ON DELETE CASCADE,
    facility  TEXT NOT NULL CHECK (facility IN ('builder', 'lab', 'pet_house')),
    tier      REAL CHECK (tier IS NULL OR (tier >= 0 AND tier <= 100)),
    PRIMARY KEY (tag, facility)
) STRICT;
INSERT INTO modifier_old (tag, facility, tier) SELECT tag, facility, tier FROM modifier;
DROP TABLE modifier;
ALTER TABLE modifier_old RENAME TO modifier;
