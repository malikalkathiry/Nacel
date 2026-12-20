ALTER TABLE workspace_connectors DROP CONSTRAINT workspace_connectors_status_check;
ALTER TABLE workspace_connectors
  ADD CONSTRAINT workspace_connectors_status_check
  CHECK (status IN ('menunggu_server', 'aktif', 'perlu_sambung_ulang', 'nonaktif'));

ALTER TABLE workspace_connectors
  ADD COLUMN imap_host text CHECK (imap_host IS NULL OR char_length(btrim(imap_host)) BETWEEN 1 AND 255),
  ADD COLUMN imap_port integer CHECK (imap_port IS NULL OR imap_port BETWEEN 1 AND 65535),
  ADD COLUMN imap_email text CHECK (imap_email IS NULL OR char_length(btrim(imap_email)) BETWEEN 3 AND 254),
  ADD COLUMN imap_secure boolean NOT NULL DEFAULT true,
  ADD COLUMN imap_uid_validity bigint CHECK (imap_uid_validity IS NULL OR imap_uid_validity >= 0),
  ADD COLUMN imap_last_uid bigint CHECK (imap_last_uid IS NULL OR imap_last_uid >= 0),
  ADD COLUMN last_error_reason text CHECK (last_error_reason IS NULL OR char_length(btrim(last_error_reason)) BETWEEN 1 AND 240),
  ADD COLUMN last_synced_at timestamptz,
  ADD COLUMN last_imported_count integer NOT NULL DEFAULT 0 CHECK (last_imported_count >= 0),
  ADD COLUMN last_skipped_count integer NOT NULL DEFAULT 0 CHECK (last_skipped_count >= 0);

GRANT UPDATE (
  imap_host,
  imap_port,
  imap_email,
  imap_secure,
  imap_uid_validity,
  imap_last_uid,
  last_error_reason,
  last_synced_at,
  last_imported_count,
  last_skipped_count
) ON workspace_connectors TO nacel_app;

CREATE POLICY gate_read ON workspace_connectors
  FOR SELECT USING (current_user = 'nacel_gate');
GRANT SELECT ON workspace_connectors TO nacel_gate;

CREATE POLICY gate_read ON cash_accounts
  FOR SELECT USING (current_user = 'nacel_gate');
GRANT SELECT ON cash_accounts TO nacel_gate;

CREATE FUNCTION list_due_imap_connectors(p_limit integer, p_min_interval_seconds integer DEFAULT 60)
RETURNS TABLE (
  id uuid,
  workspace_id uuid,
  cash_account_id uuid,
  imap_host text,
  imap_port integer,
  imap_email text,
  imap_secure boolean,
  sender_filter text,
  effective_from date,
  status text,
  imap_uid_validity bigint,
  imap_last_uid bigint,
  version integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.id,
    c.workspace_id,
    c.cash_account_id,
    c.imap_host,
    c.imap_port,
    c.imap_email,
    c.imap_secure,
    c.sender_filter,
    c.effective_from,
    c.status,
    c.imap_uid_validity,
    c.imap_last_uid,
    c.version
  FROM workspace_connectors c
  WHERE c.connector_key = 'kas_email_notifikasi'
    AND c.status IN ('menunggu_server', 'aktif')
    AND c.imap_host IS NOT NULL
    AND c.imap_port IS NOT NULL
    AND c.imap_email IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM cash_accounts a
      WHERE a.workspace_id = c.workspace_id
        AND a.id = c.cash_account_id
        AND a.archived_at IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM workspace_secrets s
      WHERE s.workspace_id = c.workspace_id
        AND s.kind = 'kas_imap:' || c.id::text
    )
    AND (
      c.last_synced_at IS NULL
      OR c.last_synced_at <= now() - make_interval(secs => GREATEST(p_min_interval_seconds, 0))
    )
  ORDER BY COALESCE(c.last_synced_at, 'epoch'::timestamptz) ASC, c.updated_at ASC
  LIMIT LEAST(GREATEST(p_limit, 1), 20);
$$;

ALTER FUNCTION list_due_imap_connectors(integer, integer) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION list_due_imap_connectors(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_due_imap_connectors(integer, integer) TO nacel_worker;

CREATE FUNCTION get_imap_connector_for_worker(p_connector_id uuid)
RETURNS TABLE (
  id uuid,
  workspace_id uuid,
  cash_account_id uuid,
  imap_host text,
  imap_port integer,
  imap_email text,
  imap_secure boolean,
  sender_filter text,
  effective_from date,
  status text,
  imap_uid_validity bigint,
  imap_last_uid bigint,
  version integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.id,
    c.workspace_id,
    c.cash_account_id,
    c.imap_host,
    c.imap_port,
    c.imap_email,
    c.imap_secure,
    c.sender_filter,
    c.effective_from,
    c.status,
    c.imap_uid_validity,
    c.imap_last_uid,
    c.version
  FROM workspace_connectors c
  WHERE c.id = p_connector_id
    AND c.connector_key = 'kas_email_notifikasi'
    AND c.status IN ('menunggu_server', 'aktif')
    AND c.imap_host IS NOT NULL
    AND c.imap_port IS NOT NULL
    AND c.imap_email IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM cash_accounts a
      WHERE a.workspace_id = c.workspace_id
        AND a.id = c.cash_account_id
        AND a.archived_at IS NULL
    );
$$;

ALTER FUNCTION get_imap_connector_for_worker(uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION get_imap_connector_for_worker(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_imap_connector_for_worker(uuid) TO nacel_worker;
