-- +migrate up
-- chess.db: Sam's chess.com games, Stockfish evals, judge labels and tags for the /chess Hub module.
-- Times are UTC ISO strings unless named *_epoch. Only the current judge's labels and tags are stored.

CREATE TABLE IF NOT EXISTS game (
    uuid          TEXT PRIMARY KEY,
    url           TEXT NOT NULL,
    archive       TEXT NOT NULL,                 -- chess.com monthly archive, 'YYYY/MM'
    end_epoch     INTEGER NOT NULL,
    time_class    TEXT NOT NULL,
    time_control  TEXT NOT NULL,
    colour        TEXT NOT NULL CHECK (colour IN ('white', 'black')),
    result        TEXT NOT NULL CHECK (result IN ('win', 'loss', 'draw')),
    end_reason    TEXT NOT NULL,                 -- chess.com code of the side that did not win (timeout, resigned, agreed...)
    rating        INTEGER,
    opp_rating    INTEGER,
    opponent      TEXT NOT NULL DEFAULT '',
    opening       TEXT NOT NULL DEFAULT '',
    family        TEXT NOT NULL DEFAULT 'other',
    pgn           TEXT NOT NULL,
    plies         INTEGER NOT NULL CHECK (plies >= 0),
    status        TEXT NOT NULL DEFAULT 'pulled' CHECK (status IN ('pulled', 'analyzed', 'failed')),
    error         TEXT,
    pulled_at     TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS game_status ON game (status);
CREATE INDEX IF NOT EXISTS game_archive ON game (archive);

CREATE TABLE IF NOT EXISTS engine_run (
    id         INTEGER PRIMARY KEY,
    sha256     TEXT NOT NULL,
    version    TEXT NOT NULL,
    net        TEXT NOT NULL DEFAULT '',
    nodes      INTEGER NOT NULL CHECK (nodes > 0),
    hash_mb    INTEGER NOT NULL,
    threads    INTEGER NOT NULL,
    multipv    INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (sha256, version, net, nodes, hash_mb, threads, multipv)
) STRICT;

CREATE TABLE IF NOT EXISTS position (
    game_uuid  TEXT NOT NULL REFERENCES game (uuid) ON DELETE CASCADE,
    ply        INTEGER NOT NULL CHECK (ply >= 0),
    fen        TEXT NOT NULL,
    eval       TEXT NOT NULL,                    -- Chesskit PositionEval JSON (lines: MultiPV 3, pv, cp/mate, depth)
    win_white  REAL NOT NULL CHECK (win_white BETWEEN 0 AND 100),
    terminal   INTEGER NOT NULL DEFAULT 0 CHECK (terminal IN (0, 1)),
    engine_run INTEGER REFERENCES engine_run (id),
    PRIMARY KEY (game_uuid, ply)
) STRICT;

CREATE TABLE IF NOT EXISTS move_label (
    game_uuid  TEXT NOT NULL REFERENCES game (uuid) ON DELETE CASCADE,
    ply        INTEGER NOT NULL CHECK (ply >= 1),   -- ply of the position after his move
    label      TEXT NOT NULL,
    win_drop   REAL NOT NULL,                        -- win% drop from his side
    deciding   INTEGER NOT NULL DEFAULT 0 CHECK (deciding IN (0, 1)),
    PRIMARY KEY (game_uuid, ply)
) STRICT;

CREATE TABLE IF NOT EXISTS tag (
    id         INTEGER PRIMARY KEY,
    game_uuid  TEXT NOT NULL REFERENCES game (uuid) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('opening', 'colour', 'time-class', 'phase', 'allowed', 'missed', 'hung-piece', 'clock')),
    name       TEXT NOT NULL,
    ply        INTEGER,
    fen        TEXT,
    pv         TEXT,                                 -- the line the detector read, UCI moves space-separated
    punished   INTEGER CHECK (punished IS NULL OR punished IN (0, 1))
) STRICT;

CREATE INDEX IF NOT EXISTS tag_game ON tag (game_uuid);
CREATE INDEX IF NOT EXISTS tag_kind ON tag (kind, name);

CREATE TABLE IF NOT EXISTS judge_run (
    id               INTEGER PRIMARY KEY,
    ran_at           TEXT NOT NULL,
    judge            TEXT NOT NULL CHECK (judge IN ('v0', 'v1')),
    commit_sha       TEXT NOT NULL DEFAULT '',
    model            TEXT NOT NULL,
    params           TEXT NOT NULL DEFAULT '{}',     -- JSON: win% model parameters (always k), deciding-move thresholds
    labels_changed   INTEGER NOT NULL DEFAULT 0,
    deciding_changed INTEGER NOT NULL DEFAULT 0,
    tags_changed     INTEGER NOT NULL DEFAULT 0,
    note             TEXT NOT NULL DEFAULT ''
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS judge_run;
DROP TABLE IF EXISTS tag;
DROP TABLE IF EXISTS move_label;
DROP TABLE IF EXISTS position;
DROP TABLE IF EXISTS engine_run;
DROP TABLE IF EXISTS game;
