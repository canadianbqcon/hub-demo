-- 013_order_issue_facts.sql - what the order-issue alerts read (notify/sources.py purchases()).
--
-- carrier_shipped: the day the carrier's page says the label was made ("Shipped / Billed
-- On" on ups.com), so a label UPS never scans rings after 3 days (Banana Republic pant,
-- labelled 2026-11-28, still unscanned 2026-12-07 with nothing said).
-- carrier_eta: the carrier's own arriving date; a slip past the store's date, or the
-- day passing with no delivery, rings.
-- store_problem: the store's email saying the box is delayed, backordered, cancelled or
-- cannot ship ("delayed, 2026-12-05: <subject>"); cleared when a later email moves it on.
-- All three written by ups_track.py / orders_mail.py. Empty means nothing known.

-- +migrate up

ALTER TABLE orders ADD COLUMN carrier_shipped TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN carrier_eta TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN store_problem TEXT NOT NULL DEFAULT '';

-- +migrate down

ALTER TABLE orders DROP COLUMN store_problem;
ALTER TABLE orders DROP COLUMN carrier_eta;
ALTER TABLE orders DROP COLUMN carrier_shipped;
