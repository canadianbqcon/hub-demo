-- 014_order_promo.sql - the discount on a Gap-family order, for the courtesy-code bell row.
--
-- promo_off: the "Promos" dollars in the order confirmation's Summary of Charges, written by
-- orders_mail.py. 0 means the summary showed no discount; NULL means not read (other stores,
-- or a mail with no summary).

-- +migrate up

ALTER TABLE orders ADD COLUMN promo_off REAL;

-- +migrate down

ALTER TABLE orders DROP COLUMN promo_off;
