-- Phase 7: key trade records by execution's own fill id instead of the composite key.
-- Rows saved before Phase 7 keep NULL here; ingestion upgrades them in place on the next poll.
ALTER TABLE processed_fills ADD COLUMN execution_fill_id BIGINT;

CREATE UNIQUE INDEX uq_processed_fills_execution_fill_id ON processed_fills (execution_fill_id);
