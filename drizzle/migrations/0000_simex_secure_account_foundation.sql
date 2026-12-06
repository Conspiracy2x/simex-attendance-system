CREATE TYPE public.app_role AS ENUM ('developer','admin','manager');
CREATE TYPE public.account_status AS ENUM ('pending_verification','pending_approval','active','rejected','suspended','deactivated');
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, full_name text NOT NULL DEFAULT '', email text NOT NULL, mobile_number text NOT NULL DEFAULT '', preferences jsonb NOT NULL DEFAULT '{"language":"en"}', created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.profiles TO authenticated; GRANT UPDATE(full_name,mobile_number,preferences) ON public.profiles TO authenticated; GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.account_access (user_id uuid PRIMARY KEY, status public.account_status NOT NULL DEFAULT 'pending_verification', modules text[] NOT NULL DEFAULT '{}', site_ids uuid[] NOT NULL DEFAULT '{}', permissions jsonb NOT NULL DEFAULT '{}', approved_at timestamptz, approved_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.account_access TO authenticated; GRANT ALL ON public.account_access TO service_role; ALTER TABLE public.account_access ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, role public.app_role NOT NULL, UNIQUE(user_id,role));
GRANT SELECT ON public.user_roles TO authenticated; GRANT ALL ON public.user_roles TO service_role; ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.system_bootstrap (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), developer_email text NOT NULL, claimed_user_id uuid, claimed_at timestamptz);
GRANT ALL ON public.system_bootstrap TO service_role; ALTER TABLE public.system_bootstrap ENABLE ROW LEVEL SECURITY;
INSERT INTO public.system_bootstrap(singleton,developer_email) VALUES (true,'simextech2025@gmail.com');
CREATE TABLE public.invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), token_hash text NOT NULL UNIQUE, recipient_email text NOT NULL, expires_at timestamptz NOT NULL, created_by uuid NOT NULL, used_by uuid, used_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.invitations TO authenticated; GRANT ALL ON public.invitations TO service_role; ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, action text NOT NULL, subject_id uuid, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.audit_logs TO authenticated; GRANT ALL ON public.audit_logs TO service_role; ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.login_activity (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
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