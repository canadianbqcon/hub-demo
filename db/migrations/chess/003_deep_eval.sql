-- +migrate up
-- deep_eval: deciding positions searched again at 4x the node budget before tagging (spec Pipeline 5).
-- Keyed by node count, so a later budget change re-searches instead of reading a shallower line.

CREATE TABLE IF NOT EXISTS deep_eval (
    game_uuid  TEXT NOT NULL REFERENCES game(uuid) ON DELETE CASCADE,
    ply        INTEGER NOT NULL,
    nodes      INTEGER NOT NULL,
    eval       TEXT NOT NULL,                 -- PositionEval JSON, same shape as position.eval
    PRIMARY KEY (game_uuid, ply, nodes)
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS deep_eval;
