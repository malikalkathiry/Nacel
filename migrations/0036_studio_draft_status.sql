ALTER TABLE posters DROP CONSTRAINT IF EXISTS posters_status_check;

ALTER TABLE posters
  ADD CONSTRAINT posters_status_check
  CHECK (status IN ('draf', 'antre', 'merender', 'siap', 'disetujui', 'gagal'));

CREATE OR REPLACE FUNCTION update_poster_scene_draft(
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
  v_old_render uuid;
  v_version integer;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  SELECT p.render_file_id INTO v_old_render
  FROM posters p
  WHERE p.workspace_id = v_workspace
    AND p.id = p_poster
    AND p.version = p_expected_version
    AND p.status NOT IN ('disetujui', 'merender')
    AND p.scene IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE posters
  SET
    scene = p_scene,
    title = COALESCE(NULLIF(btrim(p_title), ''), title),
    status = 'draf',
    render_file_id = NULL,
    rendered_prices = NULL,
    error_code = NULL,
    approved_by = NULL,
    approved_at = NULL,
    version = version + 1,
    updated_at = now()
  WHERE workspace_id = v_workspace
    AND id = p_poster
    AND version = p_expected_version
  RETURNING version INTO v_version;
  IF v_old_render IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM posters p2
    WHERE p2.workspace_id = v_workspace AND p2.render_file_id = v_old_render
  ) THEN
    DELETE FROM poster_files f
    WHERE f.workspace_id = v_workspace AND f.id = v_old_render AND f.kind = 'render';
  END IF;
  RETURN v_version;
END
$$;

ALTER FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_poster_scene_draft(uuid, integer, jsonb, text) TO nacel_app;
