CREATE POLICY gate_all ON social_posts
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, UPDATE (poster_id, updated_at) ON social_posts TO nacel_gate;

CREATE FUNCTION delete_poster_design(p_poster uuid, p_expected_version integer)
RETURNS TABLE (id uuid, title text, status text, version integer, deleted_files integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_row posters%ROWTYPE;
  v_upload_ids uuid[];
  v_deleted integer := 0;
  v_step integer := 0;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;

  SELECT * INTO v_row
  FROM posters p
  WHERE p.workspace_id = v_workspace AND p.id = p_poster
  FOR UPDATE;

  IF NOT FOUND OR v_row.version <> p_expected_version THEN
    RETURN;
  END IF;

  IF v_row.status = 'merender' THEN
    RAISE EXCEPTION 'poster sedang dirender worker' USING ERRCODE = 'NA304';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT f_id), ARRAY[]::uuid[]) INTO v_upload_ids
  FROM (
    SELECT (e.value->>'fileId')::uuid AS f_id
    FROM jsonb_each(v_row.slot_values) e
    WHERE jsonb_typeof(e.value) = 'object'
      AND e.value->>'fileId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    UNION ALL
    SELECT (l->>'fileId')::uuid AS f_id
    FROM jsonb_array_elements(COALESCE(v_row.scene->'layers', '[]'::jsonb)) l
    WHERE jsonb_typeof(l) = 'object'
      AND l->>'fileId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) ids;

  UPDATE social_posts sp
  SET poster_id = NULL, updated_at = now()
  WHERE sp.workspace_id = v_workspace AND sp.poster_id = p_poster;

  UPDATE posters p
  SET revision_of = NULL
  WHERE p.workspace_id = v_workspace AND p.revision_of = p_poster;

  DELETE FROM posters p
  WHERE p.workspace_id = v_workspace AND p.id = p_poster;

  IF v_row.render_file_id IS NOT NULL THEN
    DELETE FROM poster_files f
    WHERE f.workspace_id = v_workspace
      AND f.id = v_row.render_file_id
      AND NOT EXISTS (
        SELECT 1 FROM posters p
        WHERE p.workspace_id = v_workspace AND p.render_file_id = f.id
      );
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_deleted := v_deleted + v_step;
  END IF;

  IF cardinality(v_upload_ids) > 0 THEN
    DELETE FROM poster_files f
    WHERE f.workspace_id = v_workspace
      AND f.kind = 'upload'
      AND f.id = ANY(v_upload_ids)
      AND NOT EXISTS (
        SELECT 1 FROM posters p, jsonb_each(p.slot_values) e
        WHERE p.workspace_id = v_workspace
          AND jsonb_typeof(e.value) = 'object'
          AND e.value->>'fileId' = f.id::text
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
    GET DIAGNOSTICS v_step = ROW_COUNT;
    v_deleted := v_deleted + v_step;
  END IF;

  RETURN QUERY SELECT v_row.id, v_row.title, v_row.status, v_row.version, v_deleted;
END
$$;

REVOKE ALL ON FUNCTION delete_poster_design(uuid, integer) FROM PUBLIC;
ALTER FUNCTION delete_poster_design(uuid, integer) OWNER TO nacel_gate;
GRANT EXECUTE ON FUNCTION delete_poster_design(uuid, integer) TO nacel_app;
