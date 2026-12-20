-- 012_order_carrier_status.sql - the carrier's own word on an open parcel.
--
-- carrier_status is the status line the carrier's tracking page shows ("Label
-- Created", "On the Way", "Out for Delivery"); carrier_checked is the day it was
-- read. Written by purchases/ups_track.py on every run; the Orders card shows it
-- and sets its step bar from it, so a box UPS never picked up no longer reads as
-- shipped (Banana Republic pant, 2026-12-07). Empty means never read.

-- +migrate up

ALTER TABLE orders ADD COLUMN carrier_status TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN carrier_checked TEXT NOT NULL DEFAULT '';

-- +migrate down

ALTER TABLE orders DROP COLUMN carrier_checked;
ALTER TABLE orders DROP COLUMN carrier_status;
