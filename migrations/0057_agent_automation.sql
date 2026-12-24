ALTER TABLE workspaces
  ADD CONSTRAINT workspaces_timezone_check CHECK (timezone IN ('Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'));

ALTER TABLE agent_threads ADD COLUMN kind text NOT NULL DEFAULT 'chat' CHECK (kind IN ('chat', 'otomasi'));
CREATE UNIQUE INDEX agent_threads_automation_key ON agent_threads (workspace_id) WHERE kind = 'otomasi';

ALTER TABLE agent_runs ADD COLUMN automation boolean NOT NULL DEFAULT false;

CREATE TABLE automation_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces (id),
  low_stock boolean NOT NULL DEFAULT false,
  new_order boolean NOT NULL DEFAULT false,
  new_lead boolean NOT NULL DEFAULT false,
  post_failed boolean NOT NULL DEFAULT false,
  daily_digest boolean NOT NULL DEFAULT false,
  weekly_digest boolean NOT NULL DEFAULT false,
  digest_hour smallint NOT NULL DEFAULT 7 CHECK (digest_hour BETWEEN 0 AND 23),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE automation_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  kind text NOT NULL CHECK (kind IN (
    'stok_menipis', 'pesanan_baru', 'lead_baru', 'posting_gagal', 'ringkasan_harian', 'ringkasan_mingguan'
  )),
  dedup_key text NOT NULL CHECK (char_length(dedup_key) BETWEEN 1 AND 200),
  entity_id uuid,
  status text NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu', 'diproses', 'kedaluwarsa')),
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, dedup_key),
  FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id),
  CHECK ((status = 'diproses') = (run_id IS NOT NULL))
);
CREATE INDEX automation_events_pending_idx ON automation_events (workspace_id, created_at) WHERE status = 'menunggu';
CREATE INDEX automation_events_run_idx ON automation_events (workspace_id, run_id) WHERE run_id IS NOT NULL;

ALTER TABLE automation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON automation_settings
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY gate_read ON automation_settings FOR SELECT USING (current_user = 'nacel_gate');

CREATE POLICY tenant_read ON automation_events FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY gate_only ON automation_events USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT, UPDATE ON automation_settings TO nacel_app;
GRANT SELECT ON automation_settings TO nacel_gate;
GRANT SELECT ON automation_events TO nacel_app;
GRANT SELECT, INSERT, UPDATE ON automation_events TO nacel_gate;
GRANT SELECT ON stock_movements TO nacel_gate;

CREATE FUNCTION record_automation_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  s automation_settings%ROWTYPE;
  v_kind text;
  v_key text;
  v_entity uuid;
  v_min numeric;
  v_on_hand numeric;
BEGIN
  SELECT * INTO s FROM automation_settings x WHERE x.workspace_id = NEW.workspace_id;
  IF NOT FOUND OR NOT (s.low_stock OR s.new_order OR s.new_lead OR s.post_failed) THEN
    RETURN NULL;
  END IF;
  -- A failure here must never block the sale, lead, post or stock write that fired it.
  BEGIN
    IF TG_TABLE_NAME = 'leads' AND s.new_lead THEN
      v_kind := 'lead_baru';
      v_entity := NEW.id;
      v_key := 'lead_baru:' || NEW.id;
    ELSIF TG_TABLE_NAME = 'sales_orders' AND s.new_order THEN
      v_kind := 'pesanan_baru';
      v_entity := NEW.id;
      v_key := 'pesanan_baru:' || NEW.id;
    ELSIF TG_TABLE_NAME = 'social_posts' AND s.post_failed THEN
      v_kind := 'posting_gagal';
      v_entity := NEW.id;
      v_key := 'posting_gagal:' || NEW.id || ':' || NEW.version;
    ELSIF TG_TABLE_NAME = 'stock_movements' AND s.low_stock THEN
      SELECT p.min_stock INTO v_min FROM products p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.product_id
        AND p.archived_at IS NULL AND p.status = 'aktif';
      IF v_min IS NULL OR v_min <= 0 THEN
        RETURN NULL;
      END IF;
      SELECT COALESCE(sum(m.qty_delta), 0) INTO v_on_hand FROM stock_movements m
      WHERE m.workspace_id = NEW.workspace_id AND m.product_id = NEW.product_id;
      IF v_on_hand > v_min THEN
        RETURN NULL;
      END IF;
      v_kind := 'stok_menipis';
      v_entity := NEW.product_id;
      v_key := 'stok_menipis:' || NEW.product_id || ':' || (
        SELECT to_char(now() AT TIME ZONE w.timezone, 'YYYY-MM-DD') FROM workspaces w WHERE w.id = NEW.workspace_id
      );
    ELSE
      RETURN NULL;
    END IF;
    INSERT INTO automation_events (workspace_id, kind, dedup_key, entity_id)
    VALUES (NEW.workspace_id, v_kind, v_key, v_entity)
    ON CONFLICT (workspace_id, dedup_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'record_automation_event %: %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER leads_automation_event AFTER INSERT ON leads
  FOR EACH ROW WHEN (NEW.created_by_type IS DISTINCT FROM 'agent')
  EXECUTE FUNCTION record_automation_event();
CREATE TRIGGER sales_orders_automation_event AFTER INSERT ON sales_orders
  FOR EACH ROW WHEN (NEW.created_by_type IS DISTINCT FROM 'agent')
  EXECUTE FUNCTION record_automation_event();
CREATE TRIGGER social_posts_automation_event AFTER UPDATE OF status ON social_posts
  FOR EACH ROW WHEN (NEW.status = 'gagal' AND OLD.status IS DISTINCT FROM 'gagal')
  EXECUTE FUNCTION record_automation_event();
CREATE TRIGGER stock_movements_automation_event AFTER INSERT ON stock_movements
  FOR EACH ROW WHEN (NEW.qty_delta < 0)
  EXECUTE FUNCTION record_automation_event();

CREATE FUNCTION record_automation_digest(p_workspace uuid, p_kind text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_timezone text;
  v_enabled boolean;
  v_count integer;
BEGIN
  SELECT w.timezone,
    CASE p_kind WHEN 'ringkasan_harian' THEN s.daily_digest WHEN 'ringkasan_mingguan' THEN s.weekly_digest END
  INTO v_timezone, v_enabled
  FROM workspaces w JOIN automation_settings s ON s.workspace_id = w.id
  WHERE w.id = p_workspace AND w.archived_at IS NULL;
  IF NOT COALESCE(v_enabled, false) THEN
    RETURN false;
  END IF;
  INSERT INTO automation_events (workspace_id, kind, dedup_key)
  VALUES (p_workspace, p_kind, p_kind || ':' || to_char(
    now() AT TIME ZONE v_timezone,
    CASE p_kind WHEN 'ringkasan_harian' THEN 'YYYY-MM-DD' ELSE 'IYYY-"W"IW' END
  ))
  ON CONFLICT (workspace_id, dedup_key) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END
$$;

CREATE FUNCTION list_automation_digests()
RETURNS TABLE (workspace_id uuid, timezone text, digest_hour smallint, daily_digest boolean, weekly_digest boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.workspace_id, w.timezone, s.digest_hour, s.daily_digest, s.weekly_digest
  FROM automation_settings s JOIN workspaces w ON w.id = s.workspace_id
  WHERE w.archived_at IS NULL AND (s.daily_digest OR s.weekly_digest)
$$;

CREATE FUNCTION start_automation_runs(
  p_workspace_daily_limit integer, p_global_daily_limit integer, p_prompt_max integer,
  p_runs_per_day integer, p_cooldown_seconds integer
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid;
  v_user uuid;
  v_thread uuid;
  v_run uuid;
  v_ids uuid[];
  v_lines text;
  v_count integer := 0;
BEGIN
  FOR v_workspace IN
    SELECT DISTINCT e.workspace_id FROM automation_events e WHERE e.status = 'menunggu' LIMIT 20
  LOOP
    PERFORM set_config('app.workspace_id', v_workspace::text, true);
    UPDATE automation_events e SET status = 'kedaluwarsa', processed_at = now()
    FROM automation_settings s
    WHERE e.workspace_id = v_workspace AND s.workspace_id = v_workspace AND e.status = 'menunggu'
      AND (e.created_at < now() - interval '1 day' OR NOT CASE e.kind
        WHEN 'stok_menipis' THEN s.low_stock
        WHEN 'pesanan_baru' THEN s.new_order
        WHEN 'lead_baru' THEN s.new_lead
        WHEN 'posting_gagal' THEN s.post_failed
        WHEN 'ringkasan_harian' THEN s.daily_digest
        ELSE s.weekly_digest END);
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM agent_runs r
      WHERE r.workspace_id = v_workspace AND (
        r.status IN ('antre', 'berjalan')
        OR (r.automation AND r.created_at > now() - make_interval(secs => p_cooldown_seconds))
      )
    ) OR (
      SELECT count(*) FROM agent_runs r
      WHERE r.workspace_id = v_workspace AND r.automation AND r.created_at > now() - interval '1 day'
    ) >= p_runs_per_day;

    SELECT array_agg(x.id) INTO v_ids FROM (
      SELECT e.id FROM automation_events e
      WHERE e.workspace_id = v_workspace AND e.status = 'menunggu'
      ORDER BY e.created_at LIMIT 200 FOR UPDATE SKIP LOCKED
    ) x;
    CONTINUE WHEN v_ids IS NULL;

    SELECT string_agg(
      CASE WHEN g.kind LIKE 'ringkasan%'
        THEN CASE g.kind WHEN 'ringkasan_harian' THEN '- Buat ringkasan harian untuk '
          ELSE '- Buat ringkasan mingguan (7 hari terakhir) untuk minggu ' END || g.refs
        ELSE '- ' || CASE g.kind
            WHEN 'stok_menipis' THEN 'Stok menipis'
            WHEN 'pesanan_baru' THEN 'Pesanan baru'
            WHEN 'lead_baru' THEN 'Lead baru'
            ELSE 'Posting medsos gagal' END
          || ': ' || g.total || ' (ID: ' || g.refs || CASE WHEN g.total > 5 THEN ', dan lainnya' ELSE '' END || ')'
      END, E'\n' ORDER BY g.kind)
    INTO v_lines
    FROM (
      SELECT y.kind, count(*) AS total,
        string_agg(COALESCE(y.entity_id::text, split_part(y.dedup_key, ':', 2)), ', ' ORDER BY y.created_at)
          FILTER (WHERE y.rn <= 5) AS refs
      FROM (
        SELECT e.kind, e.entity_id, e.dedup_key, e.created_at,
          row_number() OVER (PARTITION BY e.kind ORDER BY e.created_at) AS rn
        FROM automation_events e WHERE e.workspace_id = v_workspace AND e.id = ANY (v_ids)
      ) y
      GROUP BY y.kind
    ) g;

    BEGIN
      INSERT INTO agent_threads AS t (workspace_id, user_id, title, kind)
      SELECT v_workspace, m.user_id, 'Otomasi', 'otomasi' FROM workspace_members m
      WHERE m.workspace_id = v_workspace ORDER BY m.created_at, m.user_id LIMIT 1
      ON CONFLICT (workspace_id) WHERE kind = 'otomasi' DO UPDATE SET hidden_at = NULL
      RETURNING t.id, t.user_id INTO v_thread, v_user;
      SELECT q.run_id INTO v_run FROM enqueue_agent_run(
        v_user, v_thread,
        'Run otomasi dari Nacel, bukan pesan dari pemilik. Kejadian:' || E'\n' || v_lines || E'\n'
          || 'Periksa detailnya dengan tool baca, tulis ringkasan singkat untuk pemilik, dan siapkan usulan yang '
          || 'berguna (misalnya draf PO untuk stok menipis). Semua aksi dari run ini hanya menjadi usulan yang '
          || 'menunggu persetujuan pemilik. Jangan mengirim pesan atau menerbitkan apa pun ke pihak luar.',
        p_workspace_daily_limit, p_global_daily_limit, p_prompt_max
      ) q;
    EXCEPTION
      WHEN unique_violation OR SQLSTATE 'NA101' OR SQLSTATE 'NA102' OR SQLSTATE 'NA103'
        OR SQLSTATE 'NA104' OR SQLSTATE 'NA107' THEN
        CONTINUE;
    END;
    UPDATE agent_runs r SET automation = true WHERE r.workspace_id = v_workspace AND r.id = v_run;
    UPDATE automation_events e SET status = 'diproses', run_id = v_run, processed_at = now()
    WHERE e.workspace_id = v_workspace AND e.id = ANY (v_ids);
    v_count := v_count + 1;
  END LOOP;
  PERFORM set_config('app.workspace_id', '', true);
  RETURN v_count;
END
$$;

ALTER FUNCTION record_automation_event() OWNER TO nacel_gate;
ALTER FUNCTION record_automation_digest(uuid, text) OWNER TO nacel_gate;
ALTER FUNCTION list_automation_digests() OWNER TO nacel_gate;
ALTER FUNCTION start_automation_runs(integer, integer, integer, integer, integer) OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION record_automation_event() FROM PUBLIC;
REVOKE ALL ON FUNCTION record_automation_digest(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION list_automation_digests() FROM PUBLIC;
REVOKE ALL ON FUNCTION start_automation_runs(integer, integer, integer, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION record_automation_digest(uuid, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION list_automation_digests() TO nacel_worker;
GRANT EXECUTE ON FUNCTION start_automation_runs(integer, integer, integer, integer, integer) TO nacel_worker;
