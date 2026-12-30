-- Phase 12: the loss-limit kill switch counts realized PnL per UTC day, not since the start.
-- One row per symbol and day: realized PnL (cumulative, ticks) when the day began, and the last
-- value seen that day (the next day's start).
CREATE TABLE daily_realized_pnl (
    symbol          VARCHAR(32) NOT NULL,
    trading_day     DATE        NOT NULL,
    start_realized  BIGINT      NOT NULL,
    last_realized   BIGINT      NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (symbol, trading_day)
);
