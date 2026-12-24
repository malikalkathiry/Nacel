CREATE FUNCTION set_poster_render(p_poster uuid, p_render uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_workspace uuid := current_workspace_id();
  v_old uuid;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  SELECT render_file_id INTO v_old FROM posters
    WHERE id = p_poster AND workspace_id = v_workspace FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'poster tidak ditemukan' USING ERRCODE = 'NA304';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM poster_files WHERE id = p_render AND workspace_id = v_workspace AND kind = 'render'
  ) THEN
    RAISE EXCEPTION 'berkas render tidak ditemukan' USING ERRCODE = 'NA304';
  END IF;
  UPDATE posters SET render_file_id = p_render WHERE id = p_poster AND workspace_id = v_workspace;
  IF v_old IS NOT NULL AND v_old <> p_render THEN
    DELETE FROM poster_files f
    WHERE f.id = v_old AND f.workspace_id = v_workspace AND f.kind = 'render'
      AND NOT EXISTS (SELECT 1 FROM posters p WHERE p.render_file_id = f.id);
  END IF;
END
$$;

ALTER FUNCTION set_poster_render(uuid, uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION set_poster_render(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_poster_render(uuid, uuid) TO nacel_app;
