DO $$
DECLARE
  v_name text;
BEGIN
  SELECT c.conname INTO v_name
  FROM pg_constraint c
  WHERE c.conrelid = 'public.social_posts'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%kedaluwarsa%';
  IF v_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.social_posts DROP CONSTRAINT %I', v_name);
  END IF;
END
$$;

ALTER TABLE social_posts
  ADD CONSTRAINT social_posts_status_check
  CHECK (status IN ('draf', 'terjadwal', 'menerbitkan', 'terbit', 'gagal', 'kedaluwarsa', 'dibatalkan'));

ALTER TABLE social_post_targets
  ADD COLUMN status text NOT NULL DEFAULT 'menunggu'
    CHECK (status IN ('menunggu', 'menerbitkan', 'terbit', 'gagal')),
  ADD COLUMN external_id text CHECK (external_id IS NULL OR char_length(btrim(external_id)) BETWEEN 1 AND 200),
  ADD COLUMN error_reason text CHECK (error_reason IS NULL OR char_length(btrim(error_reason)) <= 300),
  ADD COLUMN published_at timestamptz;

GRANT UPDATE (status, external_id, error_reason, published_at) ON social_post_targets TO nacel_app;

CREATE POLICY gate_all ON social_post_targets
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, UPDATE (status, error_reason) ON social_post_targets TO nacel_gate;
GRANT UPDATE (status, error_reason, version) ON social_posts TO nacel_gate;

DO $$
BEGIN
  SET LOCAL ROLE nacel_gate;
  UPDATE public.social_post_targets t
  SET status = 'terbit'
  FROM public.social_posts p
  WHERE p.workspace_id = t.workspace_id AND p.id = t.post_id AND p.status = 'terbit';
  RESET ROLE;
END
$$;

CREATE FUNCTION claim_due_social_posts(p_limit integer)
RETURNS TABLE (post_id uuid, workspace_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  UPDATE social_posts sp SET
    status = 'menerbitkan',
    error_reason = NULL,
    version = sp.version + 1,
    updated_at = now()
  WHERE (sp.workspace_id, sp.id) IN (
    SELECT d.workspace_id, d.id
    FROM social_posts d
    WHERE d.status = 'terjadwal' AND d.scheduled_at IS NOT NULL AND d.scheduled_at <= now()
    ORDER BY d.scheduled_at
    LIMIT LEAST(GREATEST(p_limit, 1), 10)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING sp.id, sp.workspace_id;
END
$$;

CREATE FUNCTION reap_stale_social_posts()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_count integer;
BEGIN
  WITH stale AS (
    UPDATE social_posts sp SET
      status = 'gagal',
      error_reason = 'Penerbitan terhenti sebelum selesai; periksa tiap kanal sebelum menerbitkan ulang',
      version = sp.version + 1,
      updated_at = now()
    WHERE sp.status = 'menerbitkan' AND sp.updated_at < now() - interval '15 minutes'
    RETURNING sp.workspace_id, sp.id
  ),
  inflight AS (
    UPDATE social_post_targets t SET
      status = 'gagal',
      error_reason = 'Tidak diketahui apakah sudah terbit; periksa di platform sebelum mencoba lagi'
    FROM stale
    WHERE t.workspace_id = stale.workspace_id AND t.post_id = stale.id AND t.status = 'menerbitkan'
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_count FROM stale;
  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION claim_due_social_posts(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION reap_stale_social_posts() FROM PUBLIC;

ALTER FUNCTION claim_due_social_posts(integer) OWNER TO nacel_gate;
ALTER FUNCTION reap_stale_social_posts() OWNER TO nacel_gate;

GRANT EXECUTE ON FUNCTION claim_due_social_posts(integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION reap_stale_social_posts() TO nacel_worker;
