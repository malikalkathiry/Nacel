CREATE TABLE workspace_secrets (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  kind text NOT NULL CHECK (char_length(btrim(kind)) BETWEEN 1 AND 80 AND kind = btrim(kind)),
  label text CHECK (label IS NULL OR char_length(btrim(label)) BETWEEN 1 AND 160),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 17 AND 16384),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  key_version integer NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  rotated_at timestamptz,
  PRIMARY KEY (workspace_id, kind)
);

ALTER TABLE workspace_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_secrets FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON workspace_secrets
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_only ON workspace_secrets
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT (workspace_id, kind, label, key_version, created_at, rotated_at)
  ON workspace_secrets TO nacel_app;
GRANT INSERT (workspace_id, kind, label, ciphertext, nonce, key_version, created_at, rotated_at)
  ON workspace_secrets TO nacel_app;
GRANT DELETE ON workspace_secrets TO nacel_app;

GRANT SELECT ON workspace_secrets TO nacel_gate;

CREATE FUNCTION read_workspace_secret(p_workspace_id uuid, p_kind text)
RETURNS TABLE (
  kind text,
  label text,
  ciphertext bytea,
  nonce bytea,
  key_version integer,
  created_at timestamptz,
  rotated_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.kind, s.label, s.ciphertext, s.nonce, s.key_version, s.created_at, s.rotated_at
  FROM workspace_secrets s
  WHERE s.workspace_id = p_workspace_id
    AND s.kind = p_kind
$$;

ALTER FUNCTION read_workspace_secret(uuid, text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION read_workspace_secret(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_secret(uuid, text) TO nacel_worker;
