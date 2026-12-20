GRANT UPDATE (name) ON users TO nacel_gate;

CREATE FUNCTION rename_user(p_user_id uuid, p_name text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'nama tidak valid';
  END IF;
  UPDATE users SET name = btrim(p_name) WHERE id = p_user_id;
  RETURN FOUND;
END
$$;

CREATE FUNCTION get_user_password_hash(p_user_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT password_hash FROM user_credentials WHERE user_id = p_user_id
$$;

CREATE FUNCTION set_user_password(p_user_id uuid, p_password_hash text, p_keep_session_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE user_credentials SET password_hash = p_password_hash, updated_at = now()
  WHERE user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE sessions SET revoked_at = now()
  WHERE user_id = p_user_id AND revoked_at IS NULL AND token_hash <> p_keep_session_hash;
  RETURN true;
END
$$;

ALTER FUNCTION rename_user(uuid, text) OWNER TO nacel_gate;
ALTER FUNCTION get_user_password_hash(uuid) OWNER TO nacel_gate;
ALTER FUNCTION set_user_password(uuid, text, text) OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION rename_user(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION get_user_password_hash(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION set_user_password(uuid, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION rename_user(uuid, text) TO nacel_app;
GRANT EXECUTE ON FUNCTION get_user_password_hash(uuid) TO nacel_app;
GRANT EXECUTE ON FUNCTION set_user_password(uuid, text, text) TO nacel_app;
