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
    RETURN v_id;
  END IF;
  DELETE FROM poster_files f
  WHERE f.workspace_id = v_workspace AND f.kind = 'upload'
    AND f.created_at < now() - interval '1 minute'
    AND NOT EXISTS (
      SELECT 1 FROM posters p
      WHERE p.workspace_id = v_workspace AND p.slot_values::text LIKE '%' || f.id::text || '%'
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

CREATE FUNCTION release_poster_upload(p_file uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  DELETE FROM poster_files f
  WHERE f.workspace_id = v_workspace AND f.kind = 'upload' AND f.id = p_file
    AND NOT EXISTS (
      SELECT 1 FROM posters p
      WHERE p.workspace_id = v_workspace AND p.slot_values::text LIKE '%' || f.id::text || '%'
    );
END
$$;

REVOKE ALL ON FUNCTION release_poster_upload(uuid) FROM PUBLIC;
ALTER FUNCTION release_poster_upload(uuid) OWNER TO nacel_gate;
GRANT EXECUTE ON FUNCTION release_poster_upload(uuid) TO nacel_app;
