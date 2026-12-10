-- Fresh standalone baseline built from the four immutable Drizzle migrations.
-- Supabase uses the UTC timestamp of the final Drizzle journal entry to order this baseline.
-- The original bootstrap seed is intentionally omitted. Only a trusted operator can arm bootstrap.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public')
     OR EXISTS (SELECT 1 FROM auth.users)
     OR EXISTS (SELECT 1 FROM storage.buckets)
     OR EXISTS (SELECT 1 FROM storage.objects)
     OR to_regnamespace('payroll_private') IS NOT NULL THEN
    RAISE EXCEPTION 'Standalone baseline requires an empty Attendance destination.';
  END IF;
END $$;


-- Source: drizzle/migrations/0000_simex_secure_account_foundation.sql
CREATE TYPE public.app_role AS ENUM ('developer','admin','manager');
CREATE TYPE public.account_status AS ENUM ('pending_verification','pending_approval','active','rejected','suspended','deactivated');
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, full_name text NOT NULL DEFAULT '', email text NOT NULL, mobile_number text NOT NULL DEFAULT '', preferences jsonb NOT NULL DEFAULT '{"language":"en"}', created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated; GRANT UPDATE(full_name,mobile_number,preferences) ON public.profiles TO authenticated; GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.account_access (user_id uuid PRIMARY KEY, status public.account_status NOT NULL DEFAULT 'pending_verification', modules text[] NOT NULL DEFAULT '{}', site_ids uuid[] NOT NULL DEFAULT '{}', permissions jsonb NOT NULL DEFAULT '{}', approved_at timestamptz, approved_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.account_access FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_access TO authenticated; GRANT ALL ON public.account_access TO service_role; ALTER TABLE public.account_access ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, role public.app_role NOT NULL, UNIQUE(user_id,role));
REVOKE ALL ON TABLE public.user_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_roles TO authenticated; GRANT ALL ON public.user_roles TO service_role; ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.system_bootstrap (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), developer_email text NOT NULL, claimed_user_id uuid, claimed_at timestamptz);
REVOKE ALL ON TABLE public.system_bootstrap FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.system_bootstrap TO service_role; ALTER TABLE public.system_bootstrap ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token_hash text NOT NULL UNIQUE, recipient_email text NOT NULL, expires_at timestamptz NOT NULL, created_by uuid NOT NULL, used_by uuid, used_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.invitations TO authenticated; GRANT ALL ON public.invitations TO service_role; ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, action text NOT NULL, subject_id uuid, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audit_logs TO authenticated; GRANT ALL ON public.audit_logs TO service_role; ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.login_activity (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.login_activity FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.login_activity TO authenticated; GRANT ALL ON public.login_activity TO service_role; ALTER TABLE public.login_activity ENABLE ROW LEVEL SECURITY;
CREATE INDEX invitations_recipient_idx ON public.invitations (lower(recipient_email)); CREATE INDEX audit_logs_created_idx ON public.audit_logs(created_at DESC); CREATE INDEX login_activity_user_idx ON public.login_activity(user_id,created_at DESC);
CREATE FUNCTION public.has_role(_user_id uuid,_role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles r JOIN public.account_access a ON a.user_id=r.user_id JOIN auth.users u ON u.id=r.user_id WHERE r.user_id=_user_id AND r.role=_role AND a.status='active' AND u.email_confirmed_at IS NOT NULL) $$;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid,public.app_role) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.has_role(uuid,public.app_role) TO authenticated,service_role;
CREATE POLICY profiles_read ON public.profiles FOR SELECT TO authenticated USING(id=auth.uid() OR public.has_role(auth.uid(),'developer'));
CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE TO authenticated USING(id=auth.uid()) WITH CHECK(id=auth.uid());
CREATE POLICY access_read ON public.account_access FOR SELECT TO authenticated USING(user_id=auth.uid() OR public.has_role(auth.uid(),'developer'));
CREATE POLICY roles_read ON public.user_roles FOR SELECT TO authenticated USING(user_id=auth.uid() OR public.has_role(auth.uid(),'developer'));
CREATE POLICY invitations_developer_read ON public.invitations FOR SELECT TO authenticated USING(public.has_role(auth.uid(),'developer'));
CREATE POLICY audit_developer_read ON public.audit_logs FOR SELECT TO authenticated USING(public.has_role(auth.uid(),'developer'));
CREATE POLICY login_read ON public.login_activity FOR SELECT TO authenticated USING(user_id=auth.uid() OR public.has_role(auth.uid(),'developer'));
CREATE FUNCTION public.validate_registration(_email text,_code text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.system_bootstrap WHERE lower(developer_email)=lower(trim(_email)) AND claimed_user_id IS NULL) OR EXISTS(SELECT 1 FROM public.invitations WHERE lower(recipient_email)=lower(trim(_email)) AND token_hash=encode(sha256(convert_to(coalesce(_code,''),'UTF8')),'hex') AND expires_at>now() AND used_at IS NULL AND revoked_at IS NULL) $$;
REVOKE EXECUTE ON FUNCTION public.validate_registration(text,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.validate_registration(text,text) TO anon,authenticated,service_role;
CREATE FUNCTION public.on_simex_user_created() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE boot boolean:=false; invite_id uuid;
BEGIN
 UPDATE public.system_bootstrap SET claimed_user_id=NEW.id,claimed_at=now() WHERE lower(developer_email)=lower(NEW.email) AND claimed_user_id IS NULL RETURNING true INTO boot;
 IF NOT coalesce(boot,false) THEN
  SELECT id INTO invite_id FROM public.invitations WHERE lower(recipient_email)=lower(NEW.email) AND expires_at>now() AND used_at IS NULL AND revoked_at IS NULL AND (token_hash=encode(sha256(convert_to(coalesce(NEW.raw_user_meta_data->>'invitation_code',''),'UTF8')),'hex') OR coalesce(NEW.raw_app_meta_data->>'provider','email') IN ('google','lovable')) ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF invite_id IS NULL THEN RAISE EXCEPTION 'A valid invitation for this email is required.'; END IF;
  UPDATE public.invitations SET used_by=NEW.id,used_at=now() WHERE id=invite_id;
 END IF;
 INSERT INTO public.profiles(id,email,full_name,mobile_number) VALUES(NEW.id,NEW.email,left(coalesce(NEW.raw_user_meta_data->>'full_name',''),120),left(coalesce(NEW.raw_user_meta_data->>'mobile_number',''),30));
 INSERT INTO public.account_access(user_id,status,modules) VALUES(NEW.id,CASE WHEN NEW.email_confirmed_at IS NULL THEN 'pending_verification'::public.account_status WHEN coalesce(boot,false) THEN 'active'::public.account_status ELSE 'pending_approval'::public.account_status END,CASE WHEN coalesce(boot,false) AND NEW.email_confirmed_at IS NOT NULL THEN ARRAY['head_office','site_office','factory'] ELSE '{}'::text[] END);
 IF coalesce(boot,false) AND NEW.email_confirmed_at IS NOT NULL THEN INSERT INTO public.user_roles(user_id,role) VALUES(NEW.id,'developer'); END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id) VALUES(NEW.id,'registration',NEW.id);
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.on_simex_user_created() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER simex_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.on_simex_user_created();
CREATE FUNCTION public.on_simex_user_verified() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.email_confirmed_at IS NOT NULL AND OLD.email_confirmed_at IS NULL THEN
  IF EXISTS(SELECT 1 FROM public.system_bootstrap WHERE claimed_user_id=NEW.id AND lower(developer_email)=lower(NEW.email)) THEN
   INSERT INTO public.user_roles(user_id,role) VALUES(NEW.id,'developer') ON CONFLICT(user_id,role) DO NOTHING;
   UPDATE public.account_access SET status='active',modules=ARRAY['head_office','site_office','factory'],approved_at=now(),updated_at=now() WHERE user_id=NEW.id;
   INSERT INTO public.audit_logs(actor_id,action,subject_id) VALUES(NEW.id,'developer_bootstrap_verified',NEW.id);
  ELSE UPDATE public.account_access SET status='pending_approval',updated_at=now() WHERE user_id=NEW.id AND status='pending_verification'; END IF;
 END IF;
 IF NEW.email IS DISTINCT FROM OLD.email THEN UPDATE public.profiles SET email=NEW.email WHERE id=NEW.id; END IF;
 RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.on_simex_user_verified() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER simex_user_verified AFTER UPDATE ON auth.users FOR EACH ROW EXECUTE FUNCTION public.on_simex_user_verified();
CREATE FUNCTION public.create_invitation(_email text,_days integer DEFAULT 7) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE token text; invitation_id uuid;
BEGIN
 IF NOT public.has_role(auth.uid(),'developer') THEN RAISE EXCEPTION 'Developer access required'; END IF;
 IF _days<1 OR _days>30 OR length(trim(_email))>254 OR trim(_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'Valid email and expiry of 1 to 30 days required'; END IF;
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 INSERT INTO public.invitations(token_hash,recipient_email,expires_at,created_by) VALUES(encode(sha256(convert_to(token,'UTF8')),'hex'),lower(trim(_email)),now()+make_interval(days=>_days),auth.uid()) RETURNING id INTO invitation_id;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'invitation_created',invitation_id,jsonb_build_object('email',lower(trim(_email)))); RETURN token;
END $$;
REVOKE EXECUTE ON FUNCTION public.create_invitation(text,integer) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.create_invitation(text,integer) TO authenticated,service_role;
CREATE FUNCTION public.revoke_invitation(_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NOT public.has_role(auth.uid(),'developer') THEN RAISE EXCEPTION 'Developer access required'; END IF;
 UPDATE public.invitations SET revoked_at=now() WHERE id=_id AND used_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found or already used'; END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id) VALUES(auth.uid(),'invitation_revoked',_id); END $$;
REVOKE EXECUTE ON FUNCTION public.revoke_invitation(uuid) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.revoke_invitation(uuid) TO authenticated,service_role;
CREATE FUNCTION public.manage_account(_user_id uuid,_status public.account_status,_role public.app_role,_modules text[],_site_ids uuid[] DEFAULT '{}',_permissions jsonb DEFAULT '{}') RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NOT public.has_role(auth.uid(),'developer') THEN RAISE EXCEPTION 'Developer access required'; END IF;
 IF _user_id=auth.uid() OR EXISTS(SELECT 1 FROM public.system_bootstrap WHERE claimed_user_id=_user_id) THEN RAISE EXCEPTION 'Initial Developer account cannot be changed here'; END IF;
 IF NOT _modules<@ARRAY['head_office','site_office','factory']::text[] OR jsonb_typeof(_permissions)<>'object' THEN RAISE EXCEPTION 'Invalid access settings'; END IF;
 IF _status NOT IN ('active','rejected','suspended','deactivated') THEN RAISE EXCEPTION 'Invalid account decision'; END IF;
 IF _status='active' AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=_user_id AND email_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'Email verification required before approval'; END IF;
 UPDATE public.account_access SET status=_status,modules=CASE WHEN _role IN ('developer','admin') THEN ARRAY['head_office','site_office','factory'] ELSE _modules END,site_ids=_site_ids,permissions=_permissions,approved_at=CASE WHEN _status='active' THEN now() ELSE approved_at END,approved_by=auth.uid(),updated_at=now() WHERE user_id=_user_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Account not found'; END IF;
 DELETE FROM public.user_roles WHERE user_id=_user_id; INSERT INTO public.user_roles(user_id,role) VALUES(_user_id,_role);
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'account_'||_status::text,_user_id,jsonb_build_object('role',_role,'modules',_modules,'sites',_site_ids,'permissions',_permissions));
END $$;
REVOKE EXECUTE ON FUNCTION public.manage_account(uuid,public.account_status,public.app_role,text[],uuid[],jsonb) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.manage_account(uuid,public.account_status,public.app_role,text[],uuid[],jsonb) TO authenticated,service_role;
CREATE FUNCTION public.record_login() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required'; END IF;
 IF EXISTS(SELECT 1 FROM public.login_activity WHERE user_id=auth.uid() AND created_at>now()-interval '1 minute') THEN RETURN; END IF;
 INSERT INTO public.login_activity(user_id) VALUES(auth.uid()); END $$;
REVOKE EXECUTE ON FUNCTION public.record_login() FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.record_login() TO authenticated,service_role;

-- Source: drizzle/migrations/0001_site_office_core.sql
CREATE FUNCTION public.is_site_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT public.has_role(auth.uid(),'developer') OR public.has_role(auth.uid(),'admin') $$;
CREATE FUNCTION public.is_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT public.has_role(auth.uid(),'developer') OR public.has_role(auth.uid(),'admin') OR public.has_role(auth.uid(),'manager') $$;
CREATE FUNCTION public.can_access_site(_site uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT public.is_site_admin() OR (public.has_role(auth.uid(),'manager') AND EXISTS(SELECT 1 FROM public.account_access a WHERE a.user_id=auth.uid() AND 'site_office'=ANY(a.modules) AND _site=ANY(a.site_ids))) $$;
CREATE FUNCTION public.photo_site_allowed(_name text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$ DECLARE sid uuid; BEGIN BEGIN sid := split_part(_name,'/',1)::uuid; EXCEPTION WHEN others THEN RETURN false; END; RETURN public.can_access_site(sid); END $$;
REVOKE EXECUTE ON FUNCTION public.is_site_admin() FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.is_site_admin() TO authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.is_staff() FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.can_access_site(uuid) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.can_access_site(uuid) TO authenticated,service_role;
REVOKE EXECUTE ON FUNCTION public.photo_site_allowed(text) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.photo_site_allowed(text) TO authenticated,service_role;

CREATE TABLE public.sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (length(trim(code)) BETWEEN 1 AND 20),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  address text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','archived')),
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  boundary_type text NOT NULL DEFAULT 'circle' CHECK (boundary_type IN ('circle','polygon')),
  radius_m integer NOT NULL DEFAULT 200 CHECK (radius_m BETWEEN 20 AND 5000),
  polygon jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(polygon)='array'),
  max_gps_accuracy_m integer NOT NULL DEFAULT 100 CHECK (max_gps_accuracy_m BETWEEN 5 AND 1000),
  working_days integer[] NOT NULL DEFAULT '{0,1,2,3,4,6}',
  policy jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(policy)='object'),
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.sites FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.sites TO authenticated; GRANT ALL ON public.sites TO service_role;
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
CREATE POLICY sites_read ON public.sites FOR SELECT TO authenticated USING (public.can_access_site(id));
CREATE POLICY sites_insert ON public.sites FOR INSERT TO authenticated WITH CHECK (public.is_site_admin());
CREATE POLICY sites_update ON public.sites FOR UPDATE TO authenticated USING (public.is_site_admin()) WITH CHECK (public.is_site_admin());

CREATE TABLE public.site_policy_versions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES public.sites(id), policy jsonb NOT NULL, working_days integer[] NOT NULL, effective_from date NOT NULL, created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.site_policy_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.site_policy_versions TO authenticated; GRANT ALL ON public.site_policy_versions TO service_role;
ALTER TABLE public.site_policy_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY policy_versions_read ON public.site_policy_versions FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE INDEX site_policy_versions_idx ON public.site_policy_versions(site_id, effective_from DESC, created_at DESC);

CREATE TABLE public.teams (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL REFERENCES public.sites(id), name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80), kind text NOT NULL DEFAULT 'team' CHECK (kind IN ('team','custom')), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')), supervisor_employee_id uuid, manager_user_id uuid, created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(site_id,name));
REVOKE ALL ON TABLE public.teams FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.teams TO authenticated; GRANT ALL ON public.teams TO service_role;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
CREATE POLICY teams_read ON public.teams FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE POLICY teams_insert ON public.teams FOR INSERT TO authenticated WITH CHECK (public.can_access_site(site_id));
CREATE POLICY teams_update ON public.teams FOR UPDATE TO authenticated USING (public.can_access_site(site_id)) WITH CHECK (public.can_access_site(site_id));

CREATE TABLE public.employees (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_code text NOT NULL UNIQUE CHECK (length(trim(employee_code)) BETWEEN 1 AND 30), full_name text NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 120), designation text NOT NULL DEFAULT '', department text NOT NULL DEFAULT '', employment_type text NOT NULL DEFAULT 'daily' CHECK (employment_type IN ('permanent','contract','daily','temporary')), mobile_number text NOT NULL DEFAULT '', joining_date date, site_id uuid NOT NULL REFERENCES public.sites(id), team_id uuid REFERENCES public.teams(id), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')), qr_token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text,'-',''), created_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.employees FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.employees TO authenticated; GRANT ALL ON public.employees TO service_role;
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
CREATE POLICY employees_read ON public.employees FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE POLICY employees_insert ON public.employees FOR INSERT TO authenticated WITH CHECK (public.can_access_site(site_id));
CREATE POLICY employees_update ON public.employees FOR UPDATE TO authenticated USING (public.can_access_site(site_id)) WITH CHECK (public.can_access_site(site_id));
CREATE INDEX employees_site_idx ON public.employees(site_id, status); CREATE INDEX employees_team_idx ON public.employees(team_id);

CREATE TABLE public.employee_transfers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.employees(id), from_site_id uuid, to_site_id uuid, from_team_id uuid, to_team_id uuid, moved_by uuid, moved_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.employee_transfers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.employee_transfers TO authenticated; GRANT ALL ON public.employee_transfers TO service_role;
ALTER TABLE public.employee_transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY transfers_read ON public.employee_transfers FOR SELECT TO authenticated USING (public.can_access_site(to_site_id) OR public.can_access_site(from_site_id));
CREATE INDEX employee_transfers_idx ON public.employee_transfers(employee_id, moved_at DESC);

CREATE TABLE public.attendance_batches (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_ref uuid NOT NULL UNIQUE, site_id uuid NOT NULL REFERENCES public.sites(id), team_id uuid REFERENCES public.teams(id), mode text NOT NULL CHECK (mode IN ('team','custom','individual')), event text NOT NULL CHECK (event IN ('morning_in','morning_out','afternoon_in','final_out')), work_date date NOT NULL, submitted_by uuid NOT NULL, submitted_at timestamptz NOT NULL DEFAULT now(), latitude double precision NOT NULL, longitude double precision NOT NULL, accuracy_m double precision, distance_m double precision, gps_verified boolean NOT NULL, exception_reason text, exception_status text CHECK (exception_status IN ('pending','approved','rejected')), exception_reviewed_by uuid, exception_reviewed_at timestamptz);
REVOKE ALL ON TABLE public.attendance_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attendance_batches TO authenticated; GRANT ALL ON public.attendance_batches TO service_role;
ALTER TABLE public.attendance_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY batches_read ON public.attendance_batches FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE INDEX attendance_batches_idx ON public.attendance_batches(site_id, work_date);

CREATE TABLE public.attendance_photos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid NOT NULL REFERENCES public.attendance_batches(id), site_id uuid NOT NULL REFERENCES public.sites(id), storage_path text NOT NULL UNIQUE, bytes integer, created_at timestamptz NOT NULL DEFAULT now(), retention_hold boolean NOT NULL DEFAULT false, deleted_at timestamptz, deletion_reason text);
REVOKE ALL ON TABLE public.attendance_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attendance_photos TO authenticated; GRANT ALL ON public.attendance_photos TO service_role;
ALTER TABLE public.attendance_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY photos_read ON public.attendance_photos FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE INDEX attendance_photos_batch_idx ON public.attendance_photos(batch_id);

CREATE TABLE public.attendance_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid NOT NULL REFERENCES public.attendance_batches(id), employee_id uuid NOT NULL REFERENCES public.employees(id), site_id uuid NOT NULL REFERENCES public.sites(id), work_date date NOT NULL, event text NOT NULL CHECK (event IN ('morning_in','morning_out','afternoon_in','final_out')), recorded_at timestamptz NOT NULL DEFAULT now(), recorded_by uuid NOT NULL, status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','pending','rejected')));
REVOKE ALL ON TABLE public.attendance_records FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.attendance_records TO authenticated; GRANT ALL ON public.attendance_records TO service_role;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
CREATE POLICY records_read ON public.attendance_records FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE UNIQUE INDEX attendance_records_once_idx ON public.attendance_records(employee_id, work_date, event) WHERE status <> 'rejected';
CREATE INDEX attendance_records_site_idx ON public.attendance_records(site_id, work_date); CREATE INDEX attendance_records_batch_idx ON public.attendance_records(batch_id);

CREATE TABLE public.attendance_corrections (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.employees(id), site_id uuid NOT NULL REFERENCES public.sites(id), work_date date NOT NULL, event text NOT NULL CHECK (event IN ('morning_in','morning_out','afternoon_in','final_out')), original_time timestamptz, proposed_time timestamptz, remove boolean NOT NULL DEFAULT false, reason text NOT NULL CHECK (length(trim(reason)) >= 5), status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), reviewed_by uuid, reviewed_at timestamptz, review_note text NOT NULL DEFAULT '', CHECK (remove OR proposed_time IS NOT NULL));
REVOKE ALL ON TABLE public.attendance_corrections FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.attendance_corrections TO authenticated; GRANT ALL ON public.attendance_corrections TO service_role;
ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;
CREATE POLICY corrections_read ON public.attendance_corrections FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE POLICY corrections_insert ON public.attendance_corrections FOR INSERT TO authenticated WITH CHECK (public.can_access_site(site_id) AND requested_by = auth.uid() AND status = 'pending');
CREATE POLICY corrections_review ON public.attendance_corrections FOR UPDATE TO authenticated USING (public.is_site_admin() AND requested_by <> auth.uid() AND status = 'pending') WITH CHECK (public.is_site_admin() AND requested_by <> auth.uid());
CREATE INDEX attendance_corrections_idx ON public.attendance_corrections(site_id, work_date);

CREATE TABLE public.leave_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.employees(id), site_id uuid NOT NULL REFERENCES public.sites(id), leave_type text NOT NULL CHECK (leave_type IN ('casual','sick','annual','unpaid','other')), start_date date NOT NULL, end_date date NOT NULL, half_day boolean NOT NULL DEFAULT false, reason text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), reviewed_by uuid, reviewed_at timestamptz, CHECK (end_date >= start_date));
REVOKE ALL ON TABLE public.leave_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.leave_requests TO authenticated; GRANT ALL ON public.leave_requests TO service_role;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY leave_read ON public.leave_requests FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE POLICY leave_insert ON public.leave_requests FOR INSERT TO authenticated WITH CHECK (public.can_access_site(site_id) AND requested_by = auth.uid() AND status = 'pending');
CREATE POLICY leave_review ON public.leave_requests FOR UPDATE TO authenticated USING (public.is_site_admin()) WITH CHECK (public.is_site_admin());
CREATE INDEX leave_requests_idx ON public.leave_requests(site_id, start_date, end_date);

CREATE TABLE public.holidays (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid REFERENCES public.sites(id), day date NOT NULL, name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120), kind text NOT NULL DEFAULT 'holiday' CHECK (kind IN ('holiday','working_day')), created_by uuid, created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON TABLE public.holidays FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,DELETE ON public.holidays TO authenticated; GRANT ALL ON public.holidays TO service_role;
ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;
CREATE POLICY holidays_read ON public.holidays FOR SELECT TO authenticated USING (CASE WHEN site_id IS NULL THEN public.is_staff() ELSE public.can_access_site(site_id) END);
CREATE POLICY holidays_insert ON public.holidays FOR INSERT TO authenticated WITH CHECK (public.is_site_admin());
CREATE POLICY holidays_delete ON public.holidays FOR DELETE TO authenticated USING (public.is_site_admin());
CREATE INDEX holidays_day_idx ON public.holidays(day);

CREATE TABLE public.overtime_approvals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.employees(id), site_id uuid NOT NULL REFERENCES public.sites(id), work_date date NOT NULL, minutes integer NOT NULL CHECK (minutes >= 0), status text NOT NULL CHECK (status IN ('approved','rejected')), decided_by uuid NOT NULL, decided_at timestamptz NOT NULL DEFAULT now(), UNIQUE(employee_id, work_date));
REVOKE ALL ON TABLE public.overtime_approvals FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.overtime_approvals TO authenticated; GRANT ALL ON public.overtime_approvals TO service_role;
ALTER TABLE public.overtime_approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY overtime_read ON public.overtime_approvals FOR SELECT TO authenticated USING (public.can_access_site(site_id));
CREATE POLICY overtime_insert ON public.overtime_approvals FOR INSERT TO authenticated WITH CHECK (public.is_site_admin() AND decided_by = auth.uid());
CREATE POLICY overtime_update ON public.overtime_approvals FOR UPDATE TO authenticated USING (public.is_site_admin()) WITH CHECK (public.is_site_admin() AND decided_by = auth.uid());

CREATE FUNCTION public.site_row_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='UPDATE' THEN NEW.updated_at := now(); END IF;
 IF TG_OP='INSERT' THEN NEW.created_by := auth.uid(); END IF;
 RETURN NEW; END $$;
CREATE TRIGGER sites_before BEFORE INSERT OR UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.site_row_changed();
CREATE FUNCTION public.site_policy_versioned() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='INSERT' OR NEW.policy IS DISTINCT FROM OLD.policy OR NEW.working_days IS DISTINCT FROM OLD.working_days THEN
  INSERT INTO public.site_policy_versions(site_id,policy,working_days,effective_from,created_by) VALUES(NEW.id,NEW.policy,NEW.working_days,(now() AT TIME ZONE 'Asia/Dhaka')::date,auth.uid());
 END IF; RETURN NULL; END $$;
CREATE TRIGGER sites_policy_version AFTER INSERT OR UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.site_policy_versioned();

CREATE FUNCTION public.employee_row_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='INSERT' THEN NEW.created_by := auth.uid(); ELSE NEW.updated_at := now(); NEW.qr_token := OLD.qr_token;
  IF NEW.site_id <> OLD.site_id AND NEW.team_id IS NOT DISTINCT FROM OLD.team_id THEN NEW.team_id := NULL; END IF; END IF;
 IF NEW.team_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.teams t WHERE t.id=NEW.team_id AND t.site_id=NEW.site_id) THEN RAISE EXCEPTION 'The team belongs to a different site.'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER employees_before BEFORE INSERT OR UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employee_row_changed();
CREATE FUNCTION public.employee_transfer_logged() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NEW.site_id IS DISTINCT FROM OLD.site_id OR NEW.team_id IS DISTINCT FROM OLD.team_id THEN
  INSERT INTO public.employee_transfers(employee_id,from_site_id,to_site_id,from_team_id,to_team_id,moved_by) VALUES(NEW.id,OLD.site_id,NEW.site_id,OLD.team_id,NEW.team_id,auth.uid());
 END IF; RETURN NULL; END $$;
CREATE TRIGGER employees_transfer AFTER UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.employee_transfer_logged();

CREATE FUNCTION public.correction_row_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  NEW.requested_by := auth.uid(); NEW.requested_at := now(); NEW.status := 'pending'; NEW.reviewed_by := NULL; NEW.reviewed_at := NULL;
  SELECT e.site_id INTO NEW.site_id FROM public.employees e WHERE e.id=NEW.employee_id;
  SELECT r.recorded_at INTO NEW.original_time FROM public.attendance_records r WHERE r.employee_id=NEW.employee_id AND r.work_date=NEW.work_date AND r.event=NEW.event AND r.status='confirmed';
  IF NEW.work_date > (now() AT TIME ZONE 'Asia/Dhaka')::date THEN RAISE EXCEPTION 'A correction cannot be for a future date.'; END IF;
 ELSE
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'This request has already been decided.'; END IF;
  NEW.employee_id := OLD.employee_id; NEW.site_id := OLD.site_id; NEW.work_date := OLD.work_date; NEW.event := OLD.event; NEW.original_time := OLD.original_time; NEW.proposed_time := OLD.proposed_time; NEW.remove := OLD.remove; NEW.reason := OLD.reason; NEW.requested_by := OLD.requested_by; NEW.requested_at := OLD.requested_at;
  NEW.reviewed_by := auth.uid(); NEW.reviewed_at := now();
 END IF; RETURN NEW; END $$;
CREATE TRIGGER corrections_before BEFORE INSERT OR UPDATE ON public.attendance_corrections FOR EACH ROW EXECUTE FUNCTION public.correction_row_changed();

CREATE FUNCTION public.leave_row_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='INSERT' THEN NEW.requested_by := auth.uid(); NEW.requested_at := now(); NEW.status := 'pending'; NEW.reviewed_by := NULL; NEW.reviewed_at := NULL;
  SELECT e.site_id INTO NEW.site_id FROM public.employees e WHERE e.id=NEW.employee_id;
 ELSE NEW.employee_id := OLD.employee_id; NEW.site_id := OLD.site_id; NEW.requested_by := OLD.requested_by; NEW.requested_at := OLD.requested_at; NEW.reviewed_by := auth.uid(); NEW.reviewed_at := now(); END IF;
 RETURN NEW; END $$;
CREATE TRIGGER leave_before BEFORE INSERT OR UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION public.leave_row_changed();

CREATE FUNCTION public.audit_row_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE row_id uuid; BEGIN
 IF TG_OP='DELETE' THEN row_id := OLD.id; ELSE row_id := NEW.id; END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(), TG_TABLE_NAME||'_'||lower(TG_OP), row_id, CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) WHEN TG_OP='UPDATE' THEN jsonb_build_object('before',to_jsonb(OLD),'after',to_jsonb(NEW)) ELSE '{}'::jsonb END);
 RETURN NULL; END $$;
CREATE TRIGGER sites_audit AFTER INSERT OR UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER teams_audit AFTER INSERT OR UPDATE ON public.teams FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER employees_audit AFTER UPDATE ON public.employees FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER corrections_audit AFTER INSERT OR UPDATE ON public.attendance_corrections FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER leave_audit AFTER INSERT OR UPDATE ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER holidays_audit AFTER INSERT OR DELETE ON public.holidays FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
CREATE TRIGGER overtime_audit AFTER INSERT OR UPDATE ON public.overtime_approvals FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
REVOKE EXECUTE ON FUNCTION public.site_row_changed(), public.site_policy_versioned(), public.employee_row_changed(), public.employee_transfer_logged(), public.correction_row_changed(), public.leave_row_changed(), public.audit_row_change() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.geo_distance_m(lat1 double precision,lng1 double precision,lat2 double precision,lng2 double precision) RETURNS double precision LANGUAGE sql IMMUTABLE SET search_path=public AS $$ SELECT 2*6371000*asin(least(1,sqrt(power(sin(radians(lat2-lat1)/2),2)+cos(radians(lat1))*cos(radians(lat2))*power(sin(radians(lng2-lng1)/2),2)))) $$;
CREATE FUNCTION public.point_in_polygon(_lat double precision,_lng double precision,_poly jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE n int := jsonb_array_length(_poly); i int; j int; inside boolean := false; yi double precision; xi double precision; yj double precision; xj double precision;
BEGIN
 IF n < 3 THEN RETURN false; END IF;
 j := n-1;
 FOR i IN 0..n-1 LOOP
  yi := (_poly->i->>0)::double precision; xi := (_poly->i->>1)::double precision; yj := (_poly->j->>0)::double precision; xj := (_poly->j->>1)::double precision;
  IF ((yi > _lat) <> (yj > _lat)) AND (_lng < (xj-xi)*(_lat-yi)/(yj-yi)+xi) THEN inside := NOT inside; END IF;
  j := i;
 END LOOP;
 RETURN inside; END $$;

CREATE FUNCTION public.submit_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_exception_reason text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.sites; existing public.attendance_batches; b_id uuid; now_ts timestamptz := now(); local_ts timestamp := now() AT TIME ZONE 'Asia/Dhaka'; d date; t time; dist double precision; inside boolean; verified boolean; rec_status text; p text; e record; skipped jsonb := '[]'::jsonb; n int := 0; reason text; win int; open_t time; mi boolean; mo boolean; ai boolean; fo boolean;
BEGIN
 d := local_ts::date; t := local_ts::time;
 IF auth.uid() IS NULL OR NOT public.can_access_site(_site_id) THEN RAISE EXCEPTION 'You are not allowed to record attendance for this site.'; END IF;
 IF _client_ref IS NULL OR _mode NOT IN ('team','custom','individual') OR _event NOT IN ('morning_in','morning_out','afternoon_in','final_out') THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
 IF coalesce(array_length(_employee_ids,1),0) = 0 THEN RAISE EXCEPTION 'Select at least one worker.'; END IF;
 IF array_length(_employee_ids,1) > 500 THEN RAISE EXCEPTION 'Too many workers in one submission.'; END IF;
 SELECT * INTO existing FROM public.attendance_batches WHERE client_ref=_client_ref;
 IF FOUND THEN
  IF existing.submitted_by <> auth.uid() THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
  RETURN jsonb_build_object('batch_id',existing.id,'recorded',(SELECT count(*) FROM public.attendance_records r WHERE r.batch_id=existing.id),'skipped','[]'::jsonb,'gps_verified',existing.gps_verified,'distance_m',existing.distance_m,'duplicate',true);
 END IF;
 SELECT * INTO s FROM public.sites WHERE id=_site_id;
 IF s.status <> 'active' THEN RAISE EXCEPTION 'This site is not active.'; END IF;
 IF s.latitude IS NULL OR s.longitude IS NULL THEN RAISE EXCEPTION 'This site has no location boundary yet. Ask an Admin to set it.'; END IF;
 IF _lat IS NULL OR _lng IS NULL OR _lat NOT BETWEEN -90 AND 90 OR _lng NOT BETWEEN -180 AND 180 THEN RAISE EXCEPTION 'A location reading is required.'; END IF;
 IF _team_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.teams tm WHERE tm.id=_team_id AND tm.site_id=_site_id) THEN RAISE EXCEPTION 'That team does not belong to this site.'; END IF;
 dist := public.geo_distance_m(s.latitude,s.longitude,_lat,_lng);
 inside := CASE WHEN s.boundary_type='polygon' THEN public.point_in_polygon(_lat,_lng,s.polygon) ELSE dist <= s.radius_m END;
 verified := inside AND _accuracy IS NOT NULL AND _accuracy <= s.max_gps_accuracy_m;
 IF NOT verified AND length(trim(coalesce(_exception_reason,''))) < 10 THEN
  IF NOT inside THEN RAISE EXCEPTION 'You are outside the site boundary (about % m from the site centre).', round(dist);
  ELSE RAISE EXCEPTION 'Your location reading is not accurate enough (within % m is required).', s.max_gps_accuracy_m; END IF;
 END IF;
 rec_status := CASE WHEN verified THEN 'confirmed' ELSE 'pending' END;
 open_t := CASE _event WHEN 'morning_in' THEN coalesce(s.policy->>'morningOpen','06:30')::time WHEN 'afternoon_in' THEN coalesce(s.policy->>'afternoonOpen','13:30')::time ELSE NULL END;
 IF open_t IS NOT NULL AND t < open_t THEN RAISE EXCEPTION 'This check-in opens at %.', to_char(open_t,'HH24:MI'); END IF;
 win := coalesce((s.policy->>'photoWindowMin')::int, 15);
 IF coalesce(array_length(_photo_paths,1),0) = 0 THEN RAISE EXCEPTION 'At least one live photograph is required.'; END IF;
 IF array_length(_photo_paths,1) > 6 THEN RAISE EXCEPTION 'Too many photographs in one submission.'; END IF;
 FOREACH p IN ARRAY _photo_paths LOOP
  IF p NOT LIKE _site_id::text||'/%' OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=p AND o.owner_id=auth.uid()::text AND o.created_at > now_ts - make_interval(mins=>win)) THEN
   RAISE EXCEPTION 'A photograph is missing or was taken too long ago. Take a new photograph and try again.';
  END IF;
 END LOOP;
 INSERT INTO public.attendance_batches(client_ref,site_id,team_id,mode,event,work_date,submitted_by,submitted_at,latitude,longitude,accuracy_m,distance_m,gps_verified,exception_reason,exception_status)
  VALUES(_client_ref,_site_id,_team_id,_mode,_event,d,auth.uid(),now_ts,_lat,_lng,_accuracy,dist,verified,CASE WHEN verified THEN NULL ELSE left(trim(_exception_reason),500) END,CASE WHEN verified THEN NULL ELSE 'pending' END) RETURNING id INTO b_id;
 INSERT INTO public.attendance_photos(batch_id,site_id,storage_path,bytes)
  SELECT b_id,_site_id,o.name,nullif(o.metadata->>'size','')::int FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=ANY(_photo_paths);
 FOR e IN SELECT u.id AS req_id, em.id AS emp_id, em.site_id, em.status FROM (SELECT DISTINCT x AS id FROM unnest(_employee_ids) x) u LEFT JOIN public.employees em ON em.id=u.id ORDER BY u.id LOOP
  reason := NULL;
  IF e.emp_id IS NULL OR e.site_id <> _site_id THEN reason := 'Not assigned to this site';
  ELSIF e.status <> 'active' THEN reason := 'Not an active worker';
  ELSE
   PERFORM pg_advisory_xact_lock(hashtextextended(e.emp_id::text||d::text,0));
   SELECT coalesce(bool_or(r.event='morning_in'),false),coalesce(bool_or(r.event='morning_out'),false),coalesce(bool_or(r.event='afternoon_in'),false),coalesce(bool_or(r.event='final_out'),false) INTO mi,mo,ai,fo FROM public.attendance_records r WHERE r.employee_id=e.emp_id AND r.work_date=d AND r.status<>'rejected';
   reason := CASE _event
    WHEN 'morning_in' THEN CASE WHEN mi OR mo OR ai OR fo THEN 'Already has attendance today' END
    WHEN 'morning_out' THEN CASE WHEN NOT mi THEN 'Not checked in this morning' WHEN mo OR ai OR fo THEN 'Already checked out' END
    WHEN 'afternoon_in' THEN CASE WHEN ai OR fo THEN 'Already recorded' END
    ELSE CASE WHEN fo THEN 'Already checked out' WHEN NOT (ai OR (mi AND NOT mo)) THEN 'Not currently checked in' END END;
  END IF;
  IF reason IS NULL THEN
   INSERT INTO public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status) VALUES(b_id,e.emp_id,_site_id,d,_event,now_ts,auth.uid(),rec_status);
   n := n+1;
  ELSE skipped := skipped || jsonb_build_object('employee_id',e.req_id,'reason',reason); END IF;
 END LOOP;
 IF n = 0 THEN RAISE EXCEPTION 'No workers could be recorded: %.', coalesce(skipped->0->>'reason','none selected'); END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),CASE WHEN verified THEN 'attendance_submitted' ELSE 'attendance_exception_requested' END,b_id,jsonb_build_object('site',_site_id,'team',_team_id,'event',_event,'mode',_mode,'recorded',n,'skipped',jsonb_array_length(skipped),'distance_m',round(dist)));
 RETURN jsonb_build_object('batch_id',b_id,'recorded',n,'skipped',skipped,'gps_verified',verified,'distance_m',dist,'duplicate',false);
END $$;
REVOKE EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],text) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],text) TO authenticated,service_role;

CREATE FUNCTION public.review_exception(_batch_id uuid,_approve boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE b public.attendance_batches; BEGIN
 IF NOT public.is_site_admin() THEN RAISE EXCEPTION 'Admin access required'; END IF;
 SELECT * INTO b FROM public.attendance_batches WHERE id=_batch_id FOR UPDATE;
 IF NOT FOUND OR b.exception_status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'This request has already been decided.'; END IF;
 IF b.submitted_by = auth.uid() THEN RAISE EXCEPTION 'You cannot decide your own exception request.'; END IF;
 UPDATE public.attendance_batches SET exception_status=CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, exception_reviewed_by=auth.uid(), exception_reviewed_at=now() WHERE id=_batch_id;
 UPDATE public.attendance_records SET status=CASE WHEN _approve THEN 'confirmed' ELSE 'rejected' END WHERE batch_id=_batch_id AND status='pending';
 INSERT INTO public.audit_logs(actor_id,action,subject_id) VALUES(auth.uid(),CASE WHEN _approve THEN 'attendance_exception_approved' ELSE 'attendance_exception_rejected' END,_batch_id);
END $$;
REVOKE EXECUTE ON FUNCTION public.review_exception(uuid,boolean) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.review_exception(uuid,boolean) TO authenticated,service_role;

CREATE FUNCTION public.attendance_days(_from date,_to date,_site_id uuid DEFAULT NULL,_employee_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; allowed uuid[];
BEGIN
 IF _from IS NULL OR _to IS NULL OR _to < _from OR _to - _from > 92 THEN RAISE EXCEPTION 'Choose a period of up to three months.'; END IF;
 allowed := ARRAY(SELECT st.id FROM public.sites st WHERE public.can_access_site(st.id) AND (_site_id IS NULL OR st.id=_site_id));
 WITH base AS (
  SELECT r.employee_id,r.work_date,r.event,r.recorded_at FROM public.attendance_records r WHERE r.status='confirmed' AND r.work_date BETWEEN _from AND _to AND r.site_id=ANY(allowed) AND (_employee_id IS NULL OR r.employee_id=_employee_id)
 ), corr AS (
  SELECT DISTINCT ON (c.employee_id,c.work_date,c.event) c.employee_id,c.work_date,c.event,c.proposed_time,c.remove FROM public.attendance_corrections c WHERE c.status='approved' AND c.work_date BETWEEN _from AND _to AND c.site_id=ANY(allowed) AND (_employee_id IS NULL OR c.employee_id=_employee_id) ORDER BY c.employee_id,c.work_date,c.event,c.reviewed_at DESC
 ), merged AS (
  SELECT employee_id,work_date,event, CASE WHEN c.event IS NULL THEN b.recorded_at WHEN c.remove THEN NULL ELSE c.proposed_time END AS ts, (c.event IS NOT NULL) AS corrected
  FROM base b FULL JOIN corr c USING (employee_id,work_date,event)
 ), days AS (
  SELECT employee_id,work_date,
   max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='morning_in') AS mi, max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='morning_out') AS mo,
   max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='afternoon_in') AS ai, max(extract(epoch FROM ts)::bigint) FILTER (WHERE event='final_out') AS fo, bool_or(corrected) AS corrected
  FROM merged WHERE ts IS NOT NULL GROUP BY employee_id,work_date)
 SELECT coalesce(jsonb_agg(jsonb_build_array(employee_id,work_date,mi,mo,ai,fo,corrected)),'[]'::jsonb) INTO result FROM days;
 RETURN result;
END $$;
REVOKE EXECUTE ON FUNCTION public.attendance_days(date,date,uuid,uuid) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.attendance_days(date,date,uuid,uuid) TO authenticated,service_role;

CREATE FUNCTION public.staff_directory() RETURNS TABLE(user_id uuid, full_name text, role public.app_role, site_ids uuid[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT p.id, coalesce(nullif(p.full_name,''),'Unnamed user'), r.role, CASE WHEN public.is_site_admin() THEN a.site_ids ELSE '{}'::uuid[] END
 FROM public.profiles p JOIN public.account_access a ON a.user_id=p.id AND a.status='active' JOIN public.user_roles r ON r.user_id=p.id WHERE public.is_staff() $$;
REVOKE EXECUTE ON FUNCTION public.staff_directory() FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.staff_directory() TO authenticated,service_role;

CREATE FUNCTION public.set_site_managers(_site_id uuid,_user_ids uuid[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NOT public.is_site_admin() THEN RAISE EXCEPTION 'Admin access required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.sites WHERE id=_site_id) THEN RAISE EXCEPTION 'Site not found'; END IF;
 UPDATE public.account_access a SET site_ids = CASE WHEN a.user_id=ANY(_user_ids) THEN ARRAY(SELECT DISTINCT x FROM unnest(a.site_ids||_site_id) x) ELSE array_remove(a.site_ids,_site_id) END, updated_at=now()
  WHERE EXISTS(SELECT 1 FROM public.user_roles r WHERE r.user_id=a.user_id AND r.role='manager') AND (a.user_id=ANY(_user_ids) OR _site_id=ANY(a.site_ids));
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'site_managers_set',_site_id,jsonb_build_object('managers',_user_ids));
END $$;
REVOKE EXECUTE ON FUNCTION public.set_site_managers(uuid,uuid[]) FROM PUBLIC,anon; GRANT EXECUTE ON FUNCTION public.set_site_managers(uuid,uuid[]) TO authenticated,service_role;

CREATE POLICY attendance_photos_read ON storage.objects FOR SELECT TO authenticated USING (bucket_id='attendance-photos' AND public.photo_site_allowed(name));
CREATE POLICY attendance_photos_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id='attendance-photos' AND public.photo_site_allowed(name));

-- Source: drizzle/migrations/0002_strict_gps_and_qr_attendance.sql
ALTER TABLE public.attendance_batches DROP CONSTRAINT attendance_batches_mode_check;
ALTER TABLE public.attendance_batches ADD CONSTRAINT attendance_batches_mode_check CHECK (mode IN ('team','custom','individual','qr'));

DROP FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],text);

CREATE FUNCTION public.submit_attendance(_client_ref uuid,_site_id uuid,_team_id uuid,_mode text,_event text,_employee_ids uuid[],_lat double precision,_lng double precision,_accuracy double precision,_photo_paths text[],_gps_age_s integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.sites; existing public.attendance_batches; b_id uuid; now_ts timestamptz := now(); local_ts timestamp := now() AT TIME ZONE 'Asia/Dhaka'; d date; t time; dist double precision; inside boolean; p text; e record; skipped jsonb := '[]'::jsonb; n int := 0; reason text; win int; open_t time; mi boolean; mo boolean; ai boolean; fo boolean;
BEGIN
 d := local_ts::date; t := local_ts::time;
 IF auth.uid() IS NULL OR NOT public.can_access_site(_site_id) THEN RAISE EXCEPTION 'You are not allowed to record attendance for this site.'; END IF;
 IF _client_ref IS NULL OR _mode NOT IN ('team','custom','individual','qr') OR _event NOT IN ('morning_in','morning_out','afternoon_in','final_out') THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
 IF coalesce(array_length(_employee_ids,1),0) = 0 THEN RAISE EXCEPTION 'Select at least one worker.'; END IF;
 IF array_length(_employee_ids,1) > 500 THEN RAISE EXCEPTION 'Too many workers in one submission.'; END IF;
 IF _mode = 'qr' AND array_length(_employee_ids,1) <> 1 THEN RAISE EXCEPTION 'A QR scan records one worker at a time.'; END IF;
 SELECT * INTO existing FROM public.attendance_batches WHERE client_ref=_client_ref;
 IF FOUND THEN
  IF existing.submitted_by <> auth.uid() THEN RAISE EXCEPTION 'Invalid attendance request.'; END IF;
  RETURN jsonb_build_object('batch_id',existing.id,'recorded',(SELECT count(*) FROM public.attendance_records r WHERE r.batch_id=existing.id),'skipped','[]'::jsonb,'gps_verified',existing.gps_verified,'distance_m',existing.distance_m,'duplicate',true);
 END IF;
 SELECT * INTO s FROM public.sites WHERE id=_site_id;
 IF s.status <> 'active' THEN RAISE EXCEPTION 'This site is not active.'; END IF;
 IF s.latitude IS NULL OR s.longitude IS NULL OR (s.boundary_type='polygon' AND (s.polygon IS NULL OR jsonb_typeof(s.polygon::jsonb) <> 'array' OR jsonb_array_length(s.polygon::jsonb) < 3)) THEN RAISE EXCEPTION 'This site has no valid location boundary yet. Ask an Admin to set it.'; END IF;
 IF _lat IS NULL OR _lng IS NULL OR _lat NOT BETWEEN -90 AND 90 OR _lng NOT BETWEEN -180 AND 180 THEN RAISE EXCEPTION 'A location reading is required.'; END IF;
 IF _accuracy IS NULL OR _accuracy < 0 THEN RAISE EXCEPTION 'A location reading with its accuracy is required.'; END IF;
 IF _gps_age_s IS NULL OR _gps_age_s < 0 OR _gps_age_s > 600 THEN RAISE EXCEPTION 'Your location reading is too old. Check your location again and record this attendance again.'; END IF;
 IF _team_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.teams tm WHERE tm.id=_team_id AND tm.site_id=_site_id) THEN RAISE EXCEPTION 'That team does not belong to this site.'; END IF;
 dist := public.geo_distance_m(s.latitude,s.longitude,_lat,_lng);
 inside := CASE WHEN s.boundary_type='polygon' THEN public.point_in_polygon(_lat,_lng,s.polygon) ELSE dist <= s.radius_m END;
 IF NOT inside THEN RAISE EXCEPTION 'You are outside the site boundary (about % m from the site centre). Attendance can only be recorded inside the site.', round(dist); END IF;
 IF _accuracy > s.max_gps_accuracy_m THEN RAISE EXCEPTION 'Your location reading is not accurate enough (within % m is required).', s.max_gps_accuracy_m; END IF;
 open_t := CASE _event WHEN 'morning_in' THEN coalesce(s.policy->>'morningOpen','06:30')::time WHEN 'afternoon_in' THEN coalesce(s.policy->>'afternoonOpen','13:30')::time ELSE NULL END;
 IF open_t IS NOT NULL AND t < open_t THEN RAISE EXCEPTION 'This check-in opens at %.', to_char(open_t,'HH24:MI'); END IF;
 win := coalesce((s.policy->>'photoWindowMin')::int, 15);
 IF _mode = 'qr' THEN
  IF coalesce(array_length(_photo_paths,1),0) > 0 THEN RAISE EXCEPTION 'QR attendance does not take photographs.'; END IF;
 ELSE
  IF coalesce(array_length(_photo_paths,1),0) = 0 THEN RAISE EXCEPTION 'At least one live photograph is required.'; END IF;
  IF array_length(_photo_paths,1) > 6 THEN RAISE EXCEPTION 'Too many photographs in one submission.'; END IF;
  FOREACH p IN ARRAY _photo_paths LOOP
   IF p NOT LIKE _site_id::text||'/%' OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=p AND o.owner_id=auth.uid()::text AND o.created_at > now_ts - make_interval(mins=>win)) THEN
    RAISE EXCEPTION 'A photograph is missing or was taken too long ago. Take a new photograph and try again.';
   END IF;
  END LOOP;
 END IF;
 INSERT INTO public.attendance_batches(client_ref,site_id,team_id,mode,event,work_date,submitted_by,submitted_at,latitude,longitude,accuracy_m,distance_m,gps_verified,exception_reason,exception_status)
  VALUES(_client_ref,_site_id,_team_id,_mode,_event,d,auth.uid(),now_ts,_lat,_lng,_accuracy,dist,true,NULL,NULL) RETURNING id INTO b_id;
 IF _mode <> 'qr' THEN
  INSERT INTO public.attendance_photos(batch_id,site_id,storage_path,bytes)
   SELECT b_id,_site_id,o.name,nullif(o.metadata->>'size','')::int FROM storage.objects o WHERE o.bucket_id='attendance-photos' AND o.name=ANY(_photo_paths);
 END IF;
 FOR e IN SELECT u.id AS req_id, em.id AS emp_id, em.site_id, em.status FROM (SELECT DISTINCT x AS id FROM unnest(_employee_ids) x) u LEFT JOIN public.employees em ON em.id=u.id ORDER BY u.id LOOP
  reason := NULL;
  IF e.emp_id IS NULL OR e.site_id <> _site_id THEN reason := 'Not assigned to this site';
  ELSIF e.status <> 'active' THEN reason := 'Not an active worker';
  ELSE
   PERFORM pg_advisory_xact_lock(hashtextextended(e.emp_id::text||d::text,0));
   SELECT coalesce(bool_or(r.event='morning_in'),false),coalesce(bool_or(r.event='morning_out'),false),coalesce(bool_or(r.event='afternoon_in'),false),coalesce(bool_or(r.event='final_out'),false) INTO mi,mo,ai,fo FROM public.attendance_records r WHERE r.employee_id=e.emp_id AND r.work_date=d AND r.status<>'rejected';
   reason := CASE _event
    WHEN 'morning_in' THEN CASE WHEN mi OR mo OR ai OR fo THEN 'Already has attendance today' END
    WHEN 'morning_out' THEN CASE WHEN NOT mi THEN 'Not checked in this morning' WHEN mo OR ai OR fo THEN 'Already checked out' END
    WHEN 'afternoon_in' THEN CASE WHEN ai OR fo THEN 'Already recorded' END
    ELSE CASE WHEN fo THEN 'Already checked out' WHEN NOT (ai OR (mi AND NOT mo)) THEN 'Not currently checked in' END END;
  END IF;
  IF reason IS NULL THEN
   INSERT INTO public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status) VALUES(b_id,e.emp_id,_site_id,d,_event,now_ts,auth.uid(),'confirmed');
   n := n+1;
  ELSE skipped := skipped || jsonb_build_object('employee_id',e.req_id,'reason',reason); END IF;
 END LOOP;
 IF n = 0 THEN RAISE EXCEPTION 'No workers could be recorded: %.', coalesce(skipped->0->>'reason','none selected'); END IF;
 INSERT INTO public.audit_logs(actor_id,action,subject_id,details) VALUES(auth.uid(),'attendance_submitted',b_id,jsonb_build_object('site',_site_id,'team',_team_id,'event',_event,'mode',_mode,'recorded',n,'skipped',jsonb_array_length(skipped),'distance_m',round(dist),'accuracy_m',round(_accuracy)));
 RETURN jsonb_build_object('batch_id',b_id,'recorded',n,'skipped',skipped,'gps_verified',true,'distance_m',dist,'duplicate',false,'recorded_at',extract(epoch FROM now_ts)::bigint);
END $$;
REVOKE EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.submit_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer) TO authenticated,service_role;

-- Source: drizzle/migrations/0003_safe_site_deletion.sql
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

-- A private Supabase Storage bucket. The baseline's existing INSERT and SELECT
-- policies on storage.objects restrict authenticated access to the assigned site.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('attendance-photos', 'attendance-photos', false, 2097152, ARRAY['image/webp', 'image/jpeg']);
