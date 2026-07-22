-- ============================================================================
--  Read-only role for query execution.
--  The backend connects to the TARGET database as `ro_user`. This is a hard
--  defense-in-depth boundary alongside the application-level SQL validator:
--  even if a mutating statement slipped past validation, this role cannot run it.
-- ============================================================================

-- Create the login role (idempotent-ish: guarded for re-runs).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ro_user') THEN
    CREATE ROLE ro_user LOGIN PASSWORD 'ro_pass';
  END IF;
END
$$;

-- No write privileges anywhere; connect + read only.
REVOKE ALL ON DATABASE ecommerce FROM ro_user;
GRANT CONNECT ON DATABASE ecommerce TO ro_user;

GRANT USAGE ON SCHEMA public TO ro_user;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ro_user;

-- Make sure it can read the system catalogs the introspector needs.
GRANT SELECT ON ALL TABLES IN SCHEMA pg_catalog TO ro_user;
GRANT SELECT ON ALL TABLES IN SCHEMA information_schema TO ro_user;

-- Apply SELECT automatically to any tables created later, too.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ro_user;

-- Belt and braces: this role may never create objects in public.
REVOKE CREATE ON SCHEMA public FROM ro_user;
