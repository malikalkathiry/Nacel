CREATE TABLE poster_files (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  kind text NOT NULL CHECK (kind IN ('render', 'upload')),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  name text CHECK (name IS NULL OR length(name) BETWEEN 1 AND 200),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 8388608),
  size_bytes integer GENERATED ALWAYS AS (octet_length(bytes)) STORED,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  CHECK (kind = 'render' OR octet_length(bytes) <= 2097152)
);
CREATE INDEX poster_files_kind_idx ON poster_files (workspace_id, kind, created_at);

CREATE TABLE posters (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  template_key text NOT NULL,
  slot_values jsonb NOT NULL CHECK (octet_length(slot_values::text) <= 16384),
  status text NOT NULL DEFAULT 'antre' CHECK (status IN ('antre', 'merender', 'siap', 'disetujui', 'gagal')),
  render_file_id uuid,
  rendered_prices jsonb,
  error_code text,
  worker_id text,
  started_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, render_file_id) REFERENCES poster_files (workspace_id, id),
  FOREIGN KEY (workspace_id, approved_by) REFERENCES workspace_members (workspace_id, user_id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE INDEX posters_list_idx ON posters (workspace_id, created_at DESC);
CREATE INDEX posters_queue_idx ON posters (created_at) WHERE status = 'antre';

ALTER TABLE poster_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE poster_files FORCE ROW LEVEL SECURITY;
ALTER TABLE posters ENABLE ROW LEVEL SECURITY;
ALTER TABLE posters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON posters
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY gate_all ON posters USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY tenant_read ON poster_files FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY gate_all ON poster_files USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT ON posters TO nacel_app;
GRANT UPDATE (title, slot_values, status, error_code, approved_by, approved_at, version, updated_at) ON posters TO nacel_app;
GRANT SELECT ON poster_files TO nacel_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON posters, poster_files TO nacel_gate;
CREATE POLICY poster_gate_read ON products FOR SELECT USING (current_user = 'nacel_gate');
GRANT SELECT ON products TO nacel_gate;

CREATE FUNCTION store_poster_upload(p_name text, p_mime text, p_bytes bytea, p_max_files integer)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_head bytea;
  v_id uuid;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  IF p_bytes IS NULL OR octet_length(p_bytes) NOT BETWEEN 1 AND 2097152 THEN
    RAISE EXCEPTION 'ukuran berkas tidak valid' USING ERRCODE = 'NA301';
  END IF;
  v_head := substring(p_bytes FROM 1 FOR 12);
  IF NOT (
    (p_mime = 'image/png' AND substring(v_head FROM 1 FOR 4) = '\x89504e47'::bytea)
    OR (p_mime = 'image/jpeg' AND substring(v_head FROM 1 FOR 3) = '\xffd8ff'::bytea)
    OR (p_mime = 'image/webp' AND substring(v_head FROM 1 FOR 4) = '\x52494646'::bytea
        AND substring(v_head FROM 9 FOR 4) = '\x57454250'::bytea)
  ) THEN
    RAISE EXCEPTION 'jenis berkas tidak valid' USING ERRCODE = 'NA302';
  END IF;
  SELECT f.id INTO v_id FROM poster_files f
  WHERE f.workspace_id = v_workspace AND f.kind = 'upload' AND f.sha256 = encode(sha256(p_bytes), 'hex');
  IF FOUND THEN
    RETURN v_id;
  END IF;
  IF (SELECT count(*) FROM poster_files f WHERE f.workspace_id = v_workspace AND f.kind = 'upload') >= p_max_files THEN
    RAISE EXCEPTION 'batas unggahan tercapai' USING ERRCODE = 'NA303';
  END IF;
  INSERT INTO poster_files (workspace_id, kind, mime, name, bytes, sha256)
  VALUES (v_workspace, 'upload', p_mime, left(p_name, 200), p_bytes, encode(sha256(p_bytes), 'hex'))
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE FUNCTION list_queued_poster_renders(p_limit integer)
RETURNS TABLE (poster_id uuid, version integer)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT p.id, p.version FROM posters p WHERE p.status = 'antre' ORDER BY p.created_at LIMIT LEAST(GREATEST(p_limit, 1), 20)
$$;

CREATE FUNCTION claim_poster_render(p_poster uuid, p_worker text)
RETURNS TABLE (workspace_id uuid, template_key text, slot_values jsonb, version integer, prices jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_row posters%ROWTYPE;
  v_prices jsonb;
BEGIN
  SELECT * INTO v_row FROM posters p WHERE p.id = p_poster AND p.status = 'antre' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE posters p SET status = 'merender', worker_id = p_worker, started_at = now(), error_code = NULL
  WHERE p.workspace_id = v_row.workspace_id AND p.id = v_row.id;
  SELECT COALESCE(jsonb_object_agg(e.key, pr.sell_price_idr), '{}'::jsonb) INTO v_prices
  FROM jsonb_each(v_row.slot_values) e
  JOIN products pr ON pr.workspace_id = v_row.workspace_id AND pr.id = (e.value->>'productId')::uuid
  WHERE jsonb_typeof(e.value) = 'object' AND e.value ? 'productId';
  RETURN QUERY SELECT v_row.workspace_id, v_row.template_key, v_row.slot_values, v_row.version, v_prices;
END
$$;

CREATE FUNCTION poster_upload_bytes(p_poster uuid, p_file uuid)
RETURNS TABLE (mime text, bytes bytea)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT f.mime, f.bytes
  FROM posters p
  JOIN poster_files f ON f.workspace_id = p.workspace_id AND f.id = p_file AND f.kind = 'upload'
  WHERE p.id = p_poster AND p.status = 'merender'
    AND EXISTS (
      SELECT 1 FROM jsonb_each(p.slot_values) e
      WHERE jsonb_typeof(e.value) = 'object' AND e.value->>'fileId' = p_file::text
    )
$$;

CREATE FUNCTION finish_poster_render(p_poster uuid, p_version integer, p_worker text, p_png bytea, p_prices jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_row posters%ROWTYPE;
  v_file uuid;
BEGIN
  SELECT * INTO v_row FROM posters p
  WHERE p.id = p_poster AND p.status = 'merender' AND p.version = p_version AND p.worker_id = p_worker FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO poster_files (workspace_id, kind, mime, bytes, sha256)
  VALUES (v_row.workspace_id, 'render', 'image/png', p_png, encode(sha256(p_png), 'hex'))
  RETURNING id INTO v_file;
  UPDATE posters p SET status = 'siap', render_file_id = v_file, rendered_prices = p_prices, error_code = NULL, updated_at = now()
  WHERE p.workspace_id = v_row.workspace_id AND p.id = v_row.id;
  IF v_row.render_file_id IS NOT NULL THEN
    DELETE FROM poster_files f WHERE f.workspace_id = v_row.workspace_id AND f.id = v_row.render_file_id;
  END IF;
  RETURN true;
END
$$;

CREATE FUNCTION fail_poster_render(p_poster uuid, p_version integer, p_worker text, p_error text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
BEGIN
  UPDATE posters p SET status = 'gagal', error_code = left(p_error, 60), updated_at = now()
  WHERE p.id = p_poster AND p.status = 'merender' AND p.version = p_version AND p.worker_id = p_worker;
  RETURN FOUND;
END
$$;

CREATE FUNCTION reap_stale_posters()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_count integer;
BEGIN
  UPDATE posters p SET
    status = 'gagal',
    error_code = CASE WHEN p.status = 'antre' THEN 'antre_kedaluwarsa' ELSE 'worker_mati' END,
    updated_at = now()
  WHERE (p.status = 'merender' AND p.started_at < now() - interval '120 seconds')
     OR (p.status = 'antre' AND p.updated_at < now() - interval '5 minutes');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  DELETE FROM poster_files f
  WHERE f.kind = 'upload' AND f.created_at < now() - interval '1 hour'
    AND NOT EXISTS (
      SELECT 1 FROM posters p, jsonb_each(p.slot_values) e
      WHERE p.workspace_id = f.workspace_id AND jsonb_typeof(e.value) = 'object' AND e.value->>'fileId' = f.id::text
    );
  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION store_poster_upload(text, text, bytea, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION list_queued_poster_renders(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_poster_render(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION poster_upload_bytes(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_poster_render(uuid, integer, text, bytea, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION fail_poster_render(uuid, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION reap_stale_posters() FROM PUBLIC;

ALTER FUNCTION store_poster_upload(text, text, bytea, integer) OWNER TO nacel_gate;
ALTER FUNCTION list_queued_poster_renders(integer) OWNER TO nacel_gate;
ALTER FUNCTION claim_poster_render(uuid, text) OWNER TO nacel_gate;
ALTER FUNCTION poster_upload_bytes(uuid, uuid) OWNER TO nacel_gate;
ALTER FUNCTION finish_poster_render(uuid, integer, text, bytea, jsonb) OWNER TO nacel_gate;
ALTER FUNCTION fail_poster_render(uuid, integer, text, text) OWNER TO nacel_gate;
ALTER FUNCTION reap_stale_posters() OWNER TO nacel_gate;

GRANT EXECUTE ON FUNCTION store_poster_upload(text, text, bytea, integer) TO nacel_app;
GRANT EXECUTE ON FUNCTION list_queued_poster_renders(integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION claim_poster_render(uuid, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION poster_upload_bytes(uuid, uuid) TO nacel_worker;
GRANT EXECUTE ON FUNCTION finish_poster_render(uuid, integer, text, bytea, jsonb) TO nacel_worker;
GRANT EXECUTE ON FUNCTION fail_poster_render(uuid, integer, text, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION reap_stale_posters() TO nacel_worker;
