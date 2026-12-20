-- 011_order_charge.sql - which book charge paid for an order.
--
-- NULL means the page matches the charge by rule (exact amount, -3 to +30 days
-- from ordered_on). A book txn.uid means he pinned that charge. An empty string
-- means he marked the order as having no charge. Read by purchases/charges.py;
-- book.db itself is never written.

-- +migrate up

ALTER TABLE orders ADD COLUMN charge_uid TEXT;

-- +migrate down

ALTER TABLE orders DROP COLUMN charge_uid;
