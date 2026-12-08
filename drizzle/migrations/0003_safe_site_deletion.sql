CREATE OR REPLACE FUNCTION public.delete_site(_site_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _site public.sites%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_site_admin() OR NOT EXISTS (
    SELECT 1 FROM public.account_access WHERE user_id = auth.uid() AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;
  SELECT * INTO _site FROM public.sites WHERE id = _site_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Site not found'; END IF;
  IF EXISTS (SELECT 1 FROM public.employees WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.teams WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_batches WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_records WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_photos WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.attendance_corrections WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.overtime_approvals WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.leave_requests WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.holidays WHERE site_id = _site_id)
    OR EXISTS (SELECT 1 FROM public.employee_transfers WHERE from_site_id = _site_id OR to_site_id = _site_id)
  THEN
    RAISE EXCEPTION 'This site has workers, teams or history and cannot be deleted. Archive it from Edit instead.';
  END IF;
  DELETE FROM public.site_policy_versions WHERE site_id = _site_id;
  UPDATE public.account_access SET site_ids = array_remove(site_ids, _site_id), updated_at = now()
    WHERE _site_id = ANY(site_ids);
  DELETE FROM public.sites WHERE id = _site_id;
  INSERT INTO public.audit_logs(actor_id, action, subject_id, details)
    VALUES(auth.uid(), 'site_deleted', _site_id, jsonb_build_object('code', _site.code, 'name', _site.name, 'schedule', _site.policy, 'working_days', _site.working_days));
END;
$$;
REVOKE ALL ON FUNCTION public.delete_site(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_site(uuid) TO authenticated;