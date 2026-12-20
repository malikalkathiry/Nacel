ALTER TABLE posters
  ADD COLUMN scene jsonb
  CHECK (
    scene IS NULL
    OR (
      octet_length(scene::text) <= 524288
      AND jsonb_typeof(scene) = 'object'
      AND jsonb_typeof(scene->'layers') = 'array'
    )
  );

CREATE OR REPLACE FUNCTION store_poster_upload(p_name text, p_mime text, p_bytes bytea, p_max_files integer)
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
    UPDATE poster_files SET created_at = now() WHERE id = v_id;
    RETURN v_id;
  END IF;
  DELETE FROM poster_files f
  WHERE f.workspace_id = v_workspace AND f.kind = 'upload'
    AND f.created_at < now() - interval '1 minute'
    AND NOT EXISTS (
      SELECT 1 FROM posters p, jsonb_each(p.slot_values) e
      WHERE p.workspace_id = v_workspace AND jsonb_typeof(e.value) = 'object' AND e.value->>'fileId' = f.id::text
    )
    AND NOT EXISTS (
      SELECT 1 FROM posters p
      WHERE p.workspace_id = v_workspace
        AND p.scene IS NOT NULL
        AND jsonb_typeof(p.scene->'layers') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(p.scene->'layers') l
          WHERE jsonb_typeof(l) = 'object' AND l->>'fileId' = f.id::text
        )
    );
  IF (SELECT count(*) FROM poster_files f WHERE f.workspace_id = v_workspace AND f.kind = 'upload') >= p_max_files THEN
    RAISE EXCEPTION 'batas unggahan tercapai' USING ERRCODE = 'NA303';
  END IF;
  INSERT INTO poster_files (workspace_id, kind, mime, name, bytes, sha256)
  VALUES (v_workspace, 'upload', p_mime, left(p_name, 200), p_bytes, encode(sha256(p_bytes), 'hex'))
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE OR REPLACE FUNCTION poster_upload_bytes(p_poster uuid, p_file uuid)
RETURNS TABLE (mime text, bytes bytea)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT f.mime, f.bytes
  FROM posters p
  JOIN poster_files f ON f.workspace_id = p.workspace_id AND f.id = p_file AND f.kind = 'upload'
  WHERE p.id = p_poster AND p.status = 'merender'
    AND (
      EXISTS (
        SELECT 1 FROM jsonb_each(p.slot_values) e
        WHERE jsonb_typeof(e.value) = 'object' AND e.value->>'fileId' = p_file::text
      )
      OR (
        p.scene IS NOT NULL
        AND jsonb_typeof(p.scene->'layers') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(p.scene->'layers') l
          WHERE jsonb_typeof(l) = 'object' AND l->>'fileId' = p_file::text
        )
      )
    )
$$;

CREATE OR REPLACE FUNCTION reap_stale_posters()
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
    )
    AND NOT EXISTS (
      SELECT 1 FROM posters p
      WHERE p.workspace_id = f.workspace_id
        AND p.scene IS NOT NULL
        AND jsonb_typeof(p.scene->'layers') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(p.scene->'layers') l
          WHERE jsonb_typeof(l) = 'object' AND l->>'fileId' = f.id::text
        )
    );
  RETURN v_count;
END
$$;

ALTER FUNCTION store_poster_upload(text, text, bytea, integer) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION store_poster_upload(text, text, bytea, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION store_poster_upload(text, text, bytea, integer) TO nacel_app;

ALTER FUNCTION poster_upload_bytes(uuid, uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION poster_upload_bytes(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION poster_upload_bytes(uuid, uuid) TO nacel_worker;

ALTER FUNCTION reap_stale_posters() OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION reap_stale_posters() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reap_stale_posters() TO nacel_worker;

CREATE FUNCTION update_poster_scene_draft(
  p_poster uuid,
  p_expected_version integer,
  p_scene jsonb,
  p_title text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_version integer;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  UPDATE posters
  SET
    scene = p_scene,
    title = COALESCE(NULLIF(btrim(p_title), ''), title),
    status = 'siap',
    error_code = NULL,
    approved_by = NULL,
    approved_at = NULL,
    version = version + 1,
    updated_at = now()
  WHERE workspace_id = v_workspace
    AND id = p_poster
    AND version = p_expected_version
    AND status NOT IN ('disetujui', 'merender')
    AND scene IS NOT NULL
  RETURNING version INTO v_version;
  RETURN v_version;
END
$$;

ALTER FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) TO nacel_app;
