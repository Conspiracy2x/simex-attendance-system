-- Add optional employee information and separately authorized payment details.
alter table public.employees add column profile_details jsonb not null default '{}';
alter table public.employees add constraint employee_profile_details_valid check (
  jsonb_typeof(profile_details) = 'object'
  and profile_details - array['email','present_address','permanent_address','emergency_name','emergency_mobile','notes'] = '{}'
  and octet_length(profile_details::text) <= 5000
  and coalesce(profile_details->>'email','') ~ '^($|[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$)'
  and coalesce(profile_details->>'emergency_mobile','') ~ '^(?:(\+?880|0)1[0-9]{9})?$'
);

create table payroll_private.employee_payment_details (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  details jsonb not null check (jsonb_typeof(details)='object'),
  updated_at timestamptz not null default now()
);
create table payroll_private.employee_payment_access (
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (site_id,user_id)
);
alter table payroll_private.employee_payment_details enable row level security;
alter table payroll_private.employee_payment_access enable row level security;
revoke all on payroll_private.employee_payment_details,payroll_private.employee_payment_access
  from public,anon,authenticated,service_role;

create function payroll_private.validate_employee_payment(p_details jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare field record;
begin
  if jsonb_typeof(p_details) is distinct from 'object'
     or p_details - array['method','bkash_number','bkash_name','bank_name','bank_holder','bank_number','branch','routing'] <> '{}' then
    raise exception 'Invalid employee payment fields.';
  end if;
  for field in select key,value from jsonb_each(p_details) loop
    if jsonb_typeof(field.value) <> 'string' or length(field.value #>> '{}') > 180 then
      raise exception 'Payment details must be text, up to 180 characters.';
    end if;
  end loop;
  if coalesce(p_details->>'method','') not in ('','cash','bkash','bank') then
    raise exception 'Choose Cash, bKash or Bank transfer.';
  end if;
  if coalesce(p_details->>'bkash_number','') !~ '^(?:(\+?880|0)1[0-9]{9})?$' then
    raise exception 'Enter a valid Bangladesh bKash mobile number.';
  end if;
  if coalesce(p_details->>'bank_number','') !~ '^($|[0-9][0-9 -]{0,39})$' then
    raise exception 'Enter the bank account number as text.';
  end if;
  if coalesce(p_details->>'routing','') !~ '^($|[0-9]{9})$' then
    raise exception 'Enter a 9-digit bank routing number.';
  end if;
  return coalesce((select jsonb_object_agg(key,value) from jsonb_each(p_details) where value <> '""'), '{}');
end $$;

create function payroll_private.can_manage_employee_payment(p_actor uuid,p_site uuid) returns boolean
language sql stable set search_path='' as $$
  select public.has_work_location(p_actor,p_site) and exists(
    select from payroll_private.employee_payment_access where user_id=p_actor and site_id=p_site
  );
$$;

create function public.employee_payment_request(
  p_site uuid, p_action text, p_subject uuid default null, p_payload jsonb default '{}'
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); stored jsonb; clean jsonb;
begin
  if not coalesce(public.has_work_location(actor,p_site),false) then
    raise exception 'Work location access required.' using errcode='42501';
  end if;
  if p_action='access' then
    return jsonb_build_object('allowed',payroll_private.can_manage_employee_payment(actor,p_site),
      'administer',public.has_role(actor,'developer'),
      'export',payroll_private.can_manage_employee_payment(actor,p_site) and payroll_private.can(actor,p_site,'export'));
  end if;
  if p_action in ('grants','grant','revoke') then
    if not public.has_role(actor,'developer') then
      raise exception 'Developer access required.' using errcode='42501';
    end if;
    if p_action='grants' then
      return coalesce((select jsonb_agg(user_id) from payroll_private.employee_payment_access where site_id=p_site),'[]');
    end if;
    if p_action='grant' then
      if not coalesce(public.has_work_location(p_subject,p_site),false) then
        raise exception 'Choose an active user with access to this work location.';
      end if;
      insert into payroll_private.employee_payment_access(site_id,user_id) values(p_site,p_subject)
        on conflict do nothing;
    else
      delete from payroll_private.employee_payment_access where site_id=p_site and user_id=p_subject;
    end if;
    if found then
      insert into public.audit_logs(actor_id,action,subject_id,details)
        values(actor,'employee_payment_access_'||p_action,p_subject,jsonb_build_object('siteId',p_site));
    end if;
    return '{}';
  end if;
  if not coalesce(payroll_private.can_manage_employee_payment(actor,p_site),false) then
    raise exception 'Employee payment access required.' using errcode='42501';
  end if;
  if p_action='export' and not payroll_private.can(actor,p_site,'export') then
    raise exception 'Payroll export permission required.' using errcode='42501';
  end if;
  perform 1 from public.employees where id=p_subject and site_id=p_site for update;
  if not found then raise exception 'Employee is no longer at this work location.'; end if;
  select details into stored from payroll_private.employee_payment_details where employee_id=p_subject;
  case p_action
    when 'masked' then
      return coalesce(stored,'{}') - array['bank_number','bkash_number','routing']
        || coalesce((select jsonb_object_agg(key,'•••• '||right(value #>> '{}',least(4,greatest(length(value #>> '{}')-1,0))))
          from jsonb_each(coalesce(stored,'{}')) where key in ('bank_number','bkash_number','routing')), '{}');
    when 'reveal', 'export' then
      insert into public.audit_logs(actor_id,action,subject_id,details)
        values(actor,'employee_payment_'||p_action,p_subject,jsonb_build_object('siteId',p_site));
      return coalesce(stored,'{}');
    when 'save' then
      clean := payroll_private.validate_employee_payment(p_payload);
      if coalesce(stored,'{}') is distinct from clean then
        if clean='{}' then
          delete from payroll_private.employee_payment_details where employee_id=p_subject;
        else
          insert into payroll_private.employee_payment_details(employee_id,details)
            values(p_subject,clean) on conflict(employee_id)
            do update set details=excluded.details,updated_at=now();
        end if;
        insert into public.audit_logs(actor_id,action,subject_id,details)
          values(actor,'employee_payment_updated',p_subject,jsonb_build_object('siteId',p_site));
      end if;
      return '{}';
    else raise exception 'Unknown employee payment action.';
  end case;
end $$;

-- Atomic batches preserve the existing duplicate-safe employee import behaviour.
create function public.import_employees_with_payment(p_site uuid,p_rows jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); entry jsonb; payment jsonb; new_id uuid;
  source public.employees%rowtype; saved jsonb:='[]';
begin
  if not coalesce(payroll_private.can_manage_employee_payment(actor,p_site),false) then
    raise exception 'Employee payment access required.' using errcode='42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception 'Import between 1 and 200 employees per batch.';
  end if;
  for entry in select value from jsonb_array_elements(p_rows) loop
    payment:=payroll_private.validate_employee_payment(coalesce(entry->'payment','{}'));
    source:=jsonb_populate_record(null::public.employees,entry-'payment');
    if source.team_id is not null and not exists(select from public.teams where id=source.team_id and site_id=p_site) then
      raise exception 'Choose a team at this work location.';
    end if;
    insert into public.employees(employee_code,full_name,designation,department,employment_type,mobile_number,
      joining_date,team_id,site_id,profile_details)
    values(source.employee_code,source.full_name,source.designation,source.department,source.employment_type,
      source.mobile_number,source.joining_date,source.team_id,p_site,coalesce(source.profile_details,'{}'))
    on conflict(employee_code) do nothing returning id into new_id;
    if found then
      saved:=saved||jsonb_build_array(jsonb_build_object('employee_code',source.employee_code));
      if payment <> '{}' then
        insert into payroll_private.employee_payment_details(employee_id,details) values(new_id,payment);
        insert into public.audit_logs(actor_id,action,subject_id,details)
          values(actor,'employee_payment_updated',new_id,jsonb_build_object('siteId',p_site));
      end if;
    end if;
  end loop;
  return saved;
end $$;

revoke execute on function payroll_private.validate_employee_payment(jsonb),
  payroll_private.can_manage_employee_payment(uuid,uuid) from public,anon,authenticated,service_role;
revoke execute on function public.employee_payment_request(uuid,text,uuid,jsonb),
  public.import_employees_with_payment(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.employee_payment_request(uuid,text,uuid,jsonb),
  public.import_employees_with_payment(uuid,jsonb) to authenticated;
