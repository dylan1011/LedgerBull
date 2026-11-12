-- Per-symbol kill-switch state (Phase 5F). Tripped on LOSS_BREACH; cleared only by manual reset.

CREATE TABLE symbol_risk_status (
    symbol      VARCHAR(32) PRIMARY KEY,
    status      VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE | KILLED
    reason      VARCHAR(512),
    tripped_at  TIMESTAMPTZ,
    reset_at    TIMESTAMPTZ,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_symbol_risk_status_status ON symbol_risk_status (status);
