-- Phase 7: who sent the order. MANUAL = a person or script, STRATEGY = the signal runner.
-- Existing rows become MANUAL. Additive only.
ALTER TABLE orders ADD COLUMN source VARCHAR(16) NOT NULL DEFAULT 'MANUAL';

CREATE INDEX idx_orders_source ON orders (source);
