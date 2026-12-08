-- +migrate up
-- Ore planner inputs per village (build clash-hub-sources, Ores tab). One typed column per input on the Dashboard tab
-- of CallMeTee's "Ore Income Bible, Ver. 2.0". Gold Pass is not here: it is read from modifier (any tier > 0).
-- Purchases are counts: raid_* and gem_* are packs bought per week, shop_* packs per month, prosp_* days used per month.
CREATE TABLE ore_setting (
    tag                 TEXT PRIMARY KEY REFERENCES account(tag) ON DELETE CASCADE,
    stock_shiny         INTEGER NOT NULL DEFAULT 0 CHECK (stock_shiny >= 0),
    stock_glowy         INTEGER NOT NULL DEFAULT 0 CHECK (stock_glowy >= 0),
    stock_starry        INTEGER NOT NULL DEFAULT 0 CHECK (stock_starry >= 0),
    event_pass          TEXT NOT NULL DEFAULT 'Paid, Max Ore'
                        CHECK (event_pass IN ('Free, No Extra', 'Free, Max Ore', 'Paid, No Extra', 'Paid, Max Ore')),
    passes_per_year     INTEGER NOT NULL DEFAULT 6 CHECK (passes_per_year BETWEEN 0 AND 52),
    league              INTEGER NOT NULL DEFAULT 34 CHECK (league BETWEEN 1 AND 34),
    war_win_pct         INTEGER NOT NULL DEFAULT 5 CHECK (war_win_pct BETWEEN 0 AND 100),
    war_tie_pct         INTEGER NOT NULL DEFAULT 95 CHECK (war_tie_pct BETWEEN 0 AND 100),
    extra_cwl_wars      INTEGER NOT NULL DEFAULT 1 CHECK (extra_cwl_wars IN (0, 1)),
    boost_days_4x       INTEGER NOT NULL DEFAULT 16 CHECK (boost_days_4x BETWEEN 0 AND 366),
    prosp_orange_blue   INTEGER NOT NULL DEFAULT 16 CHECK (prosp_orange_blue BETWEEN 0 AND 31),
    prosp_orange_purple INTEGER NOT NULL DEFAULT 0 CHECK (prosp_orange_purple BETWEEN 0 AND 31),
    prosp_purple_blue   INTEGER NOT NULL DEFAULT 0 CHECK (prosp_purple_blue BETWEEN 0 AND 31),
    raid_shiny          INTEGER NOT NULL DEFAULT 0 CHECK (raid_shiny >= 0),
    raid_glowy          INTEGER NOT NULL DEFAULT 0 CHECK (raid_glowy >= 0),
    raid_starry         INTEGER NOT NULL DEFAULT 0 CHECK (raid_starry >= 0),
    gem_shiny           INTEGER NOT NULL DEFAULT 0 CHECK (gem_shiny >= 0),
    gem_glowy           INTEGER NOT NULL DEFAULT 0 CHECK (gem_glowy >= 0),
    gem_starry          INTEGER NOT NULL DEFAULT 0 CHECK (gem_starry >= 0),
    shop_blue           INTEGER NOT NULL DEFAULT 0 CHECK (shop_blue >= 0),
    shop_blue_12k       INTEGER NOT NULL DEFAULT 0 CHECK (shop_blue_12k >= 0),
    shop_purple         INTEGER NOT NULL DEFAULT 0 CHECK (shop_purple >= 0),
    shop_orange         INTEGER NOT NULL DEFAULT 0 CHECK (shop_orange >= 0),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
    CHECK (war_win_pct + war_tie_pct <= 100)
) STRICT;

-- +migrate down
DROP TABLE IF EXISTS ore_setting;
