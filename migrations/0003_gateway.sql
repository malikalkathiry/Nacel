CREATE TABLE proposals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  proposer_type text NOT NULL CHECK (proposer_type IN ('user', 'agent', 'system')),
  proposer_id uuid,
  action_type text NOT NULL,
  risk_class text NOT NULL CHECK (risk_class IN ('R1', 'R2')),
  params jsonb NOT NULL,
  policy_version integer NOT NULL,
  request_hash text NOT NULL,
  payload_hash text NOT NULL,
  base_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text NOT NULL,
  impacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL CHECK (status IN (
    'menunggu', 'disetujui', 'disetujui_kebijakan', 'ditolak', 'kedaluwarsa',
    'digantikan', 'dibatalkan', 'berhasil', 'gagal'
  )),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid,
  approved_payload_hash text,
  decision_reason text,
  executed_at timestamptz,
  result jsonb,
  error text,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, idempotency_key),
  FOREIGN KEY (workspace_id, decided_by) REFERENCES workspace_members (workspace_id, user_id)
);
CREATE INDEX proposals_status_idx ON proposals (workspace_id, status, created_at DESC);

ALTER TABLE organizations
  ADD COLUMN created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  ADD COLUMN created_by_id uuid,
  ADD COLUMN created_by_proposal_id uuid,
  ADD FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id);
ALTER TABLE contacts
  ADD COLUMN created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  ADD COLUMN created_by_id uuid,
  ADD COLUMN created_by_proposal_id uuid,
  ADD FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id);
ALTER TABLE stock_movements
  ADD COLUMN created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  ADD COLUMN created_by_id uuid,
  ADD COLUMN created_by_proposal_id uuid,
  ADD FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id);
ALTER TABLE products
  ADD COLUMN created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  ADD COLUMN created_by_id uuid,
  ADD COLUMN created_by_proposal_id uuid,
  ADD FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id);

ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON proposals
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON proposals TO nacel_app;
GRANT UPDATE (
  status, decided_at, decided_by, approved_payload_hash, decision_reason,
  executed_at, result, error, updated_at
) ON proposals TO nacel_app;

CREATE FUNCTION guard_proposal_transition() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.approved_payload_hash IS NOT NULL AND NEW.approved_payload_hash IS DISTINCT FROM OLD.approved_payload_hash THEN
    RAISE EXCEPTION 'hash persetujuan tidak boleh diubah';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'menunggu' AND NEW.status IN ('disetujui', 'ditolak', 'kedaluwarsa', 'dibatalkan', 'digantikan'))
    OR (OLD.status = 'disetujui' AND NEW.status IN ('berhasil', 'gagal', 'kedaluwarsa', 'digantikan'))
    OR (OLD.status = 'disetujui_kebijakan' AND NEW.status IN ('berhasil', 'gagal', 'digantikan'))
  ) THEN
    RAISE EXCEPTION 'perpindahan status usulan % ke % tidak diizinkan', OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'disetujui' AND (NEW.approved_payload_hash IS DISTINCT FROM OLD.payload_hash OR NEW.decided_by IS NULL) THEN
    RAISE EXCEPTION 'persetujuan harus mengikat hash isi usulan dan pengambil keputusan';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER proposals_transition_guard BEFORE UPDATE ON proposals
  FOR EACH ROW EXECUTE FUNCTION guard_proposal_transition();

ALTER TABLE audit_events
  ADD FOREIGN KEY (workspace_id, proposal_id) REFERENCES proposals (workspace_id, id);
ALTER TABLE audit_events ADD CONSTRAINT audit_events_type_check CHECK (event_type IN (
  'usulan_dibuat', 'disetujui_kebijakan', 'disetujui', 'ditolak', 'kedaluwarsa', 'digantikan',
  'dibatalkan', 'dieksekusi', 'gagal', 'jeda_agen', 'lanjut_agen', 'percobaan_ditolak'
));

DROP POLICY audit_events_insert ON audit_events;
CREATE POLICY audit_events_insert ON audit_events FOR INSERT
  WITH CHECK (workspace_id = (SELECT current_workspace_id()) AND current_user = 'nacel_gate');
DROP POLICY tenant_isolation ON audit_chain_heads;
CREATE POLICY gate_only ON audit_chain_heads
  USING (workspace_id = (SELECT current_workspace_id()) AND current_user = 'nacel_gate')
  WITH CHECK (workspace_id = (SELECT current_workspace_id()) AND current_user = 'nacel_gate');

REVOKE INSERT ON audit_events FROM nacel_app;
REVOKE ALL ON audit_chain_heads FROM nacel_app;
GRANT SELECT, INSERT ON audit_events TO nacel_gate;
GRANT SELECT, INSERT, UPDATE ON audit_chain_heads TO nacel_gate;

CREATE FUNCTION audit_event_hash(
  p_prev_hash text, p_workspace_id uuid, p_seq bigint, p_occurred_at timestamptz,
  p_actor_type text, p_actor_id uuid, p_event_type text, p_entity_type text, p_entity_id uuid,
  p_proposal_id uuid, p_before jsonb, p_after jsonb
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    p_prev_hash, p_workspace_id, p_seq,
    to_char(p_occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    p_actor_type, p_actor_id, p_event_type, p_entity_type, p_entity_id, p_proposal_id,
    p_before, p_after
  )::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION append_audit(
  p_actor_type text, p_actor_id uuid, p_event_type text, p_entity_type text, p_entity_id uuid,
  p_proposal_id uuid, p_before jsonb, p_after jsonb
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_workspace uuid := current_workspace_id();
  v_head audit_chain_heads%ROWTYPE;
  v_seq bigint;
  v_at timestamptz := clock_timestamp();
  v_hash text;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  IF p_actor_type = 'user' AND NOT EXISTS (
    SELECT 1 FROM workspace_members m WHERE m.workspace_id = v_workspace AND m.user_id = p_actor_id
  ) THEN
    RAISE EXCEPTION 'pelaku bukan anggota workspace';
  END IF;
  IF p_actor_type = 'system' AND p_actor_id IS NOT NULL THEN
    RAISE EXCEPTION 'pelaku sistem tidak punya id';
  END IF;
  INSERT INTO audit_chain_heads (workspace_id, last_seq, last_hash)
  VALUES (v_workspace, 0, repeat('0', 64))
  ON CONFLICT (workspace_id) DO NOTHING;
  SELECT * INTO v_head FROM audit_chain_heads h WHERE h.workspace_id = v_workspace FOR UPDATE;
  v_seq := v_head.last_seq + 1;
  v_hash := audit_event_hash(
    v_head.last_hash, v_workspace, v_seq, v_at, p_actor_type, p_actor_id, p_event_type,
    p_entity_type, p_entity_id, p_proposal_id, p_before, p_after
  );
  INSERT INTO audit_events (
    workspace_id, seq, occurred_at, actor_type, actor_id, event_type, entity_type, entity_id,
    proposal_id, before, after, prev_hash, hash
  ) VALUES (
    v_workspace, v_seq, v_at, p_actor_type, p_actor_id, p_event_type, p_entity_type, p_entity_id,
    p_proposal_id, p_before, p_after, v_head.last_hash, v_hash
  );
  UPDATE audit_chain_heads h SET last_seq = v_seq, last_hash = v_hash WHERE h.workspace_id = v_workspace;
  RETURN v_seq;
END
$$;

CREATE FUNCTION verify_audit_chain()
RETURNS TABLE (valid boolean, checked bigint, broken_seq bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_workspace uuid := current_workspace_id();
  v_prev text := repeat('0', 64);
  v_count bigint := 0;
  v_head audit_chain_heads%ROWTYPE;
  r audit_events%ROWTYPE;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  FOR r IN SELECT * FROM audit_events e WHERE e.workspace_id = v_workspace ORDER BY e.seq LOOP
    v_count := v_count + 1;
    IF r.seq <> v_count OR r.prev_hash IS DISTINCT FROM v_prev OR r.hash <> audit_event_hash(
      r.prev_hash, r.workspace_id, r.seq, r.occurred_at, r.actor_type, r.actor_id, r.event_type,
      r.entity_type, r.entity_id, r.proposal_id, r.before, r.after
    ) THEN
      RETURN QUERY SELECT false, v_count - 1, r.seq;
      RETURN;
    END IF;
    v_prev := r.hash;
  END LOOP;
  SELECT * INTO v_head FROM audit_chain_heads h WHERE h.workspace_id = v_workspace;
  IF (NOT FOUND AND v_count > 0) OR (FOUND AND (v_head.last_seq <> v_count OR v_head.last_hash <> v_prev)) THEN
    RETURN QUERY SELECT false, v_count, v_count + 1;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, v_count, NULL::bigint;
END
$$;

ALTER FUNCTION append_audit(text, uuid, text, text, uuid, uuid, jsonb, jsonb) OWNER TO nacel_gate;
ALTER FUNCTION verify_audit_chain() OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION append_audit(text, uuid, text, text, uuid, uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION verify_audit_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION append_audit(text, uuid, text, text, uuid, uuid, jsonb, jsonb) TO nacel_app;
GRANT EXECUTE ON FUNCTION verify_audit_chain() TO nacel_app;
