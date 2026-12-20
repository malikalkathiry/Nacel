CREATE FUNCTION shift_assignments_keep_released() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'dirilis' AND NEW.status <> 'dirilis' THEN
    RAISE EXCEPTION 'released shift cannot return to draft' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER shift_assignments_keep_released
  BEFORE UPDATE OF status ON shift_assignments
  FOR EACH ROW EXECUTE FUNCTION shift_assignments_keep_released();
