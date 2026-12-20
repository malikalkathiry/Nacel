CREATE TABLE worker_heartbeats (
  worker_id text PRIMARY KEY CHECK (char_length(btrim(worker_id)) BETWEEN 1 AND 120),
  hermes_ok boolean NOT NULL DEFAULT false,
  last_error_code text CHECK (last_error_code IS NULL OR char_length(btrim(last_error_code)) BETWEEN 1 AND 80),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  hermes_checked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE worker_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_heartbeats FORCE ROW LEVEL SECURITY;

CREATE POLICY gate_only ON worker_heartbeats
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT, UPDATE ON worker_heartbeats TO nacel_gate;

CREATE FUNCTION record_worker_heartbeat(
  p_worker_id text,
  p_hermes_ok boolean,
  p_last_error_code text
)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO worker_heartbeats (
    worker_id, hermes_ok, last_error_code, last_seen_at, hermes_checked_at
  ) VALUES (
    btrim(p_worker_id),
    p_hermes_ok,
    NULLIF(btrim(p_last_error_code), ''),
    now(),
    now()
  )
  ON CONFLICT (worker_id) DO UPDATE SET
    hermes_ok = CASE
      WHEN EXCLUDED.last_error_code = 'belum_dicek'
        AND worker_heartbeats.last_error_code IS DISTINCT FROM 'belum_dicek'
      THEN worker_heartbeats.hermes_ok
      ELSE EXCLUDED.hermes_ok
    END,
    last_error_code = CASE
      WHEN EXCLUDED.last_error_code = 'belum_dicek'
        AND worker_heartbeats.last_error_code IS DISTINCT FROM 'belum_dicek'
      THEN worker_heartbeats.last_error_code
      ELSE EXCLUDED.last_error_code
    END,
    last_seen_at = now(),
    hermes_checked_at = CASE
      WHEN EXCLUDED.last_error_code = 'belum_dicek'
        AND worker_heartbeats.last_error_code IS DISTINCT FROM 'belum_dicek'
      THEN worker_heartbeats.hermes_checked_at
      ELSE now()
    END;
$$;

CREATE FUNCTION latest_worker_heartbeat()
RETURNS TABLE (
  worker_id text,
  hermes_ok boolean,
  last_error_code text,
  last_seen_at timestamptz,
  hermes_checked_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT worker_id, hermes_ok, last_error_code, last_seen_at, hermes_checked_at
  FROM worker_heartbeats
  ORDER BY last_seen_at DESC
  LIMIT 1;
$$;

ALTER FUNCTION record_worker_heartbeat(text, boolean, text) OWNER TO nacel_gate;
ALTER FUNCTION latest_worker_heartbeat() OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION record_worker_heartbeat(text, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION latest_worker_heartbeat() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION record_worker_heartbeat(text, boolean, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION latest_worker_heartbeat() TO nacel_app;

CREATE TABLE workspace_connectors (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  domain text NOT NULL DEFAULT 'kas' CHECK (domain IN ('kas')),
  connector_key text NOT NULL DEFAULT 'kas_email_notifikasi' CHECK (connector_key IN ('kas_email_notifikasi')),
  cash_account_id uuid NOT NULL,
  mailbox_hint text CHECK (mailbox_hint IS NULL OR char_length(btrim(mailbox_hint)) BETWEEN 3 AND 160),
  sender_filter text NOT NULL CHECK (char_length(btrim(sender_filter)) BETWEEN 3 AND 200),
  effective_from date NOT NULL,
  status text NOT NULL DEFAULT 'menunggu_server' CHECK (status IN ('menunggu_server', 'nonaktif')),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, cash_account_id, connector_key),
  FOREIGN KEY (workspace_id, cash_account_id) REFERENCES cash_accounts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);

CREATE INDEX workspace_connectors_workspace_idx
  ON workspace_connectors (workspace_id, created_at DESC);

ALTER TABLE workspace_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_connectors FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON workspace_connectors
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON workspace_connectors TO nacel_app;
GRANT UPDATE (mailbox_hint, sender_filter, effective_from, status, version, updated_at)
  ON workspace_connectors TO nacel_app;
