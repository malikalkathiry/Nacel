DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nacel_migrator') THEN
    CREATE ROLE nacel_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nacel_app') THEN
    CREATE ROLE nacel_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nacel_worker') THEN
    CREATE ROLE nacel_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nacel_gate') THEN
    CREATE ROLE nacel_gate NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;


ALTER ROLE nacel_app SET statement_timeout = '15s';
ALTER ROLE nacel_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE nacel_worker SET statement_timeout = '60s';
ALTER ROLE nacel_worker SET idle_in_transaction_session_timeout = '60s';

GRANT nacel_gate TO nacel_migrator;
GRANT nacel_app TO nacel_worker;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO nacel_migrator', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO nacel_app, nacel_worker', current_database());
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO nacel_migrator;
GRANT USAGE ON SCHEMA public TO nacel_app, nacel_worker;
GRANT USAGE, CREATE ON SCHEMA public TO nacel_gate;
