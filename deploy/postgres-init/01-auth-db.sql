-- auth-service keeps its users in its own database on the execution Postgres (same as the dev stack).
-- Runs once, when the volume is first created. Flyway in auth-service makes the tables.
CREATE DATABASE ledgerbull_auth OWNER ledgerbull;
