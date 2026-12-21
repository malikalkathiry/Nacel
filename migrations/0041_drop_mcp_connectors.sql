DO $$
BEGIN
  IF to_regclass('public.workspace_mcp_tokens') IS NOT NULL THEN
    SET LOCAL ROLE nacel_gate;
    IF EXISTS (SELECT 1 FROM public.workspace_mcp_tokens) THEN
      RAISE EXCEPTION 'workspace_mcp_tokens masih berisi baris; cabut dan bersihkan data sebelum menjalankan migrasi ini';
    END IF;
    RESET ROLE;
  END IF;
END
$$;

DROP FUNCTION IF EXISTS resolve_mcp_token(text);
DROP FUNCTION IF EXISTS revoke_mcp_token(uuid);
DROP FUNCTION IF EXISTS create_mcp_token(text, text, text, text, uuid, timestamptz);
DROP TABLE IF EXISTS workspace_mcp_tokens;
