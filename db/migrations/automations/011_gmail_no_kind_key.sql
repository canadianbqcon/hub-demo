-- +migrate up
-- Gmail keys with no kind were written domain|None by sweep_keeps before 2026-11-24; every reader
-- now files a missing kind as `other` (gmail_lane._kind), so an undo of one of those decisions
-- blocked a key nothing looks up. Rekey the stored rows to what the readers use.
UPDATE decision SET rule_key = substr(rule_key, 1, length(rule_key) - 4) || 'other'
 WHERE lane = 'gmail' AND rule_key LIKE '%|None';
-- a key blocked under both spellings keeps the newer block, as decisions.block() would
DELETE FROM rule_block WHERE lane = 'gmail' AND rule_key LIKE '%|None' AND EXISTS (
  SELECT 1 FROM rule_block b WHERE b.lane = 'gmail'
   AND b.rule_key = substr(rule_block.rule_key, 1, length(rule_block.rule_key) - 4) || 'other'
   AND b.blocked_since >= rule_block.blocked_since);
UPDATE OR REPLACE rule_block SET rule_key = substr(rule_key, 1, length(rule_key) - 4) || 'other'
 WHERE lane = 'gmail' AND rule_key LIKE '%|None';

-- +migrate down
-- One-way data fix: `|other` rows written since cannot be told apart from rekeyed ones, and the
-- old `|None` key is the bug. Nothing to undo.
