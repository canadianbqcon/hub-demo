-- +migrate up
-- 2026-11-19 (spec docs/specs/2026-11-17-clash-meta-design.md): attack-army meta per Town Hall from TrophyCoach
-- (TH9-18) and clasher.app (TH19), plus creator army links from YouTube RSS. A same-day rerun replaces the
-- snapshot in one transaction (meta.store_snapshot deletes meta_army rows itself, so it never leans on the
-- cascade below; apply_pragmas turns foreign_keys on, but a connection without it would leave orphans).
CREATE TABLE meta_snapshot (
  id           INTEGER PRIMARY KEY,
  source       TEXT NOT NULL CHECK (source IN ('trophycoach','clasher')),
  fetched_at   TEXT NOT NULL,
  source_date  TEXT NOT NULL,
  th           INTEGER NOT NULL CHECK (th BETWEEN 9 AND 19),
  window_label TEXT NOT NULL,
  baseline     REAL,
  attacks      INTEGER,
  army_count   INTEGER,
  UNIQUE (source, source_date, th)
) STRICT;

CREATE TABLE meta_army (
  id                INTEGER PRIMARY KEY,
  snapshot_id       INTEGER NOT NULL REFERENCES meta_snapshot(id) ON DELETE CASCADE,
  pos               INTEGER NOT NULL,
  slug              TEXT NOT NULL,
  army              TEXT NOT NULL,
  share             REAL,
  share_delta       REAL,
  three_star        REAL,
  vs_baseline       REAL,
  avg_stars         REAL,
  avg_destruction   REAL,
  battles           INTEGER,
  page_url          TEXT,
  army_link         TEXT,
  army_link_attacks INTEGER,
  UNIQUE (snapshot_id, slug)
) STRICT;

CREATE TABLE creator_army (
  id          INTEGER PRIMARY KEY,
  video_id    TEXT NOT NULL,
  channel     TEXT NOT NULL,
  creator     TEXT NOT NULL,
  video_title TEXT NOT NULL,
  published   TEXT NOT NULL,
  th          INTEGER NOT NULL CHECK (th BETWEEN 1 AND 19),
  army        TEXT NOT NULL,
  link        TEXT NOT NULL,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  UNIQUE (video_id, link)
) STRICT;

-- +migrate down
DROP TABLE creator_army;
DROP TABLE meta_army;
DROP TABLE meta_snapshot;
