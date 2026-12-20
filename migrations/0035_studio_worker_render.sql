CREATE FUNCTION read_poster_scene(p_poster uuid, p_version integer, p_worker text)
RETURNS TABLE (scene jsonb, prices jsonb)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    p.scene,
    COALESCE(
      (
        SELECT jsonb_object_agg(l->>'id', pr.sell_price_idr)
        FROM jsonb_array_elements(p.scene->'layers') l
        JOIN products pr
          ON pr.workspace_id = p.workspace_id
         AND pr.id = (l->>'productId')::uuid
        WHERE p.scene IS NOT NULL
          AND jsonb_typeof(p.scene->'layers') = 'array'
          AND jsonb_typeof(l) = 'object'
          AND l->>'type' = 'text'
          AND l->>'productId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      ),
      '{}'::jsonb
    )
  FROM posters p
  WHERE p.id = p_poster
    AND p.version = p_version
    AND p.worker_id = p_worker
    AND p.status = 'merender'
    AND p.scene IS NOT NULL
$$;

ALTER FUNCTION read_poster_scene(uuid, integer, text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION read_poster_scene(uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_poster_scene(uuid, integer, text) TO nacel_worker;
