-- Phase 8: LedgerBull users. Passwords are BCrypt hashes, never plain text.
CREATE TABLE users (
    id             BIGSERIAL PRIMARY KEY,
    username       VARCHAR(32)  NOT NULL UNIQUE,
    password_hash  VARCHAR(100) NOT NULL,
    role           VARCHAR(16)  NOT NULL CHECK (role IN ('TRADER', 'ADMIN')),
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
