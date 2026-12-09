-- Additive Site Office payroll migration. Existing attendance and authentication remain authoritative.
create schema payroll_private;
revoke all on schema payroll_private from public, anon, authenticated;
grant usage on schema payroll_private to authenticated, service_role;
alter default privileges in schema payroll_private revoke execute on functions from public;

create type payroll_private.capability as enum
  ('view','structures','policies','import','advances','adjustments','generate','approve','payments','reports','export');

create table payroll_private.grants (
  user_id uuid not null references auth.users(id),
  site_id uuid not null references public.sites(id),
  capability payroll_private.capability not null,
  granted_by uuid not null references auth.users(id),
  granted_at timestamptz not null default now(),
  primary key (user_id, site_id, capability)
);
create table payroll_private.structures (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  site_id uuid not null references public.sites(id),
  effective_from date not null,
  category text not null check (category in ('staff','operator','helper','worker','custom')),
  method text not null check (method in ('monthly','hourly','daily','custom')),
  custom_basis text check (custom_basis in ('monthly','hourly','daily')),
  monthly_basic bigint not null check (monthly_basic between 0 and 99999999999999),
  monthly_minutes integer not null check (monthly_minutes between 1 and 44640),
  salary_days integer not null check (salary_days between 1 and 31),
  daily_minutes integer not null check (daily_minutes between 1 and 1440),
  hourly_rate bigint check (hourly_rate between 0 and 99999999999999),
  daily_rate bigint check (daily_rate between 0 and 99999999999999),
  overtime_rate bigint check (overtime_rate between 0 and 99999999999999),
  allowances jsonb not null default '[]' check (jsonb_typeof(allowances) = 'array'),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (employee_id, site_id, effective_from),
  check ((method = 'custom') = (custom_basis is not null))
);
create table payroll_private.policies (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id),
  effective_from date not null,
  pay_leave boolean not null,
  pay_holidays boolean not null,
  pay_additional boolean not null,
  overtime_basis text not null check (overtime_basis in ('attendance_policy','approved_minutes')),
  approval_required boolean not null,
  overtime_fixed bigint check (overtime_fixed between 0 and 99999999999999),
  overtime_bps integer check (overtime_bps between 1 and 100000),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  unique(site_id,effective_from),
  check ((overtime_fixed is null) <> (overtime_bps is null)),
  check ((confirmed_by is null) = (confirmed_at is null))
);
create table payroll_private.periods (
  site_id uuid not null references public.sites(id),
  month date not null check (extract(day from month) = 1),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  primary key(site_id,month)
);
create table payroll_private.liabilities (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  site_id uuid not null,
  month date not null,
  status text not null default 'draft' check (status in ('draft','approved','partially_paid','paid','historical')),
  revision integer not null default 1 check (revision > 0),
  input_hash text not null,
  scope_sites uuid[] not null default '{}',
  calculation jsonb not null,
  net bigint not null,
  paid bigint not null default 0 check (paid >= 0),
  actor uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  unique(employee_id,month),
  foreign key (site_id,month) references payroll_private.periods(site_id,month),
  check (paid <= greatest(net,0)),
  check (status not in ('approved','partially_paid','paid') or net >= 0),
  check (status <> 'paid' or paid = net),
  check (status <> 'partially_paid' or (paid > 0 and paid < net))
);
create index payroll_liabilities_site_month_idx on payroll_private.liabilities(site_id,month,employee_id);
create index payroll_liabilities_month_status_idx on payroll_private.liabilities(month,status);
create table payroll_private.snapshots (
  liability_id uuid not null references payroll_private.liabilities(id),
  revision integer not null,
  evidence jsonb not null,
  calculation jsonb not null,
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  primary key(liability_id,revision)
);
create table payroll_private.adjustments (
  id uuid primary key,
  employee_id uuid not null references public.employees(id),
  site_id uuid not null references public.sites(id),
  month date not null check (extract(day from month) = 1),
  kind text not null check (kind in ('allowance','deduction')),
  amount bigint not null check (amount between 1 and 99999999999999),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index payroll_adjustments_employee_month_idx on payroll_private.adjustments(employee_id,site_id,month);
create table payroll_private.advances (
  id uuid primary key,
  employee_id uuid not null references public.employees(id),
  site_id uuid not null references public.sites(id),
  issued_on date not null,
  amount bigint not null check (amount between 1 and 99999999999999),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index payroll_advances_employee_idx on payroll_private.advances(employee_id,site_id,issued_on);
create table payroll_private.repayments (
  id uuid primary key,
  advance_id uuid not null references payroll_private.advances(id),
  month date not null check (extract(day from month) = 1),
  amount bigint not null check (amount between 1 and 99999999999999),
  liability_id uuid references payroll_private.liabilities(id),
  actor uuid not null references auth.users(id),
  posted_by uuid references auth.users(id),
  posted_at timestamptz,
  unique(advance_id,month),
  check ((liability_id is null) = (posted_at is null)),
  check ((posted_by is null) = (posted_at is null))
);
create table payroll_private.payments (
  id uuid primary key,
  liability_id uuid not null references payroll_private.liabilities(id),
  amount bigint not null check (amount between 1 and 99999999999999),
  paid_on date not null,
  method text not null check (method in ('cash','bank','mobile','other')),
  reference text not null check (length(btrim(reference)) between 1 and 120),
  notes text not null default '' check (length(notes) <= 500),
  reverses uuid unique references payroll_private.payments(id),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create unique index payroll_payment_reference_idx on payroll_private.payments(liability_id,lower(reference)) where reverses is null;
create table payroll_private.allocations (
  liability_id uuid not null references payroll_private.liabilities(id),
  project_id uuid not null references public.sites(id),
  method text not null check (method in ('fixed','percentage','hours')),
  weight bigint not null check (weight > 0),
  actor uuid not null references auth.users(id),
  primary key(liability_id,project_id)
);
create table payroll_private.imports (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  mode text not null check (mode in ('structures','historical')),
  target date not null,
  evidence jsonb not null,
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique(site_id,fingerprint,mode,target)
);
create table payroll_private.audit (
  id bigint generated always as identity primary key,
  site_id uuid not null references public.sites(id),
  actor uuid not null references auth.users(id),
  action text not null,
  subject uuid,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index payroll_audit_site_idx on payroll_private.audit(site_id,id desc);

do $$
declare table_name text;
begin
  foreach table_name in array array['grants','structures','policies','periods','liabilities','snapshots',
    'adjustments','advances','repayments','payments','allocations','imports','audit'] loop
    execute format('alter table payroll_private.%I enable row level security',table_name);
    execute format('revoke all on payroll_private.%I from public, anon, authenticated, service_role',table_name);
  end loop;
end $$;

create function payroll_private.can(actor uuid, site uuid, cap payroll_private.capability)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    public.has_role(actor,'developer') or
    (
      (public.has_role(actor,'admin') or (public.has_role(actor,'manager') and exists (
        select from public.account_access a where a.user_id=actor and 'site_office'=any(a.modules) and site=any(a.site_ids)
      ))) and exists (
        select from payroll_private.grants g where g.user_id=actor and g.site_id=site and g.capability='view'
      ) and exists (
        select from payroll_private.grants g where g.user_id=actor and g.site_id=site and g.capability=cap
      )
    ),false)
$$;

create function payroll_private.can_scope(actor uuid, site uuid, scope uuid[], cap payroll_private.capability)
returns boolean language sql stable set search_path = '' as $$
  select payroll_private.can(actor,site,cap)
    and not exists (select 1 from unnest(scope) covered where not payroll_private.can(actor,covered,cap))
$$;

create function payroll_private.require_access(actor uuid, site uuid, cap payroll_private.capability)
returns void language plpgsql stable set search_path = '' as $$
begin
  if actor is null or site is null or not payroll_private.can(actor,site,cap) then
    raise exception 'Payroll access denied.' using errcode='42501';
  end if;
end $$;

create function payroll_private.require_worker(worker uuid, site uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists(select from public.employees e where e.id=worker and e.site_id=site) then
    raise exception 'Employee is not assigned to this site.';
  end if;
end $$;

create function payroll_private.audit_event(site uuid, actor uuid, action text, subject uuid default null, detail jsonb default '{}')
returns void language sql set search_path = '' as $$
  insert into payroll_private.audit(site_id,actor,action,subject,detail) values(site,actor,action,subject,detail)
$$;

-- Serialize all mutations of the same worker and month, including pre-liability adjustments.
create function payroll_private.lock_month(worker uuid, period date)
returns void language plpgsql set search_path = '' as $$
begin
  if worker is null or period is null or extract(day from period)<>1 then
    raise exception 'Select an employee and the first day of a payroll month.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(worker::text || ':' || period::text, 0));
end $$;

create function payroll_private.require_draft(worker uuid, period date, site uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform payroll_private.lock_month(worker,period);
  if exists (select from payroll_private.liabilities l
    where l.employee_id=worker and l.month=period and (l.status<>'draft' or (l.site_id<>site and not site=any(l.scope_sites)))) then
    raise exception 'This payroll period already has a locked or separately scoped liability.';
  end if;
end $$;

create function payroll_private.amount(v text)
returns bigint language plpgsql immutable set search_path = '' as $$
begin
  if v is null or v !~ '^[0-9]{1,14}$' then raise exception 'Use a nonnegative integer poisha amount.'; end if;
  return v::bigint;
end $$;

create function payroll_private.new_structure(actor uuid, site uuid, payload jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare worker uuid := (payload->>'employeeId')::uuid; added uuid; allowances jsonb := coalesce(payload->'allowances','[]'); item jsonb;
begin
  perform payroll_private.require_worker(worker,site);
  if jsonb_typeof(allowances)<>'array' or jsonb_array_length(allowances)>20 then raise exception 'Invalid salary allowance list.'; end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(allowances)) <> jsonb_array_length(allowances) then
    raise exception 'Salary allowances require unique names.';
  end if;
  for item in select value from jsonb_array_elements(allowances) loop
    if nullif(btrim(item->>'id'),'') is null or length(item->>'id')>100 or
       coalesce(item->>'basis','') not in ('monthly','daily','prorated') then raise exception 'Invalid salary allowance.'; end if;
    perform payroll_private.amount(item->>'amount');
  end loop;
  insert into payroll_private.structures(employee_id,site_id,effective_from,category,method,custom_basis,monthly_basic,
    monthly_minutes,salary_days,daily_minutes,hourly_rate,daily_rate,overtime_rate,allowances,actor)
  values(worker,site,(payload->>'effectiveFrom')::date,payload->>'category',payload->>'method',nullif(payload->>'customBasis',''),
    payroll_private.amount(payload->>'monthlyBasic'),(payload->>'monthlyMinutes')::integer,(payload->>'salaryDays')::integer,
    (payload->>'standardDailyMinutes')::integer,
    case when payload->>'hourlyRate' is not null then payroll_private.amount(payload->>'hourlyRate') end,
    case when payload->>'dailyRate' is not null then payroll_private.amount(payload->>'dailyRate') end,
    case when payload->>'overtimeRate' is not null then payroll_private.amount(payload->>'overtimeRate') end,allowances,actor)
  returning id into added;
  perform payroll_private.audit_event(site,actor,'structure_created',added);
  return added;
end $$;

-- The work site wins for a verified work day. Otherwise effective transfer history
-- determines the site. Multiple recorded sites on one business date require review.
create function payroll_private.day_sites(worker uuid, first_day date, last_day date)
returns table(day date, day_site uuid, collision boolean)
language sql stable set search_path = '' as $$
  with evidence as (
    select r.work_date,r.site_id from public.attendance_records r
      join public.attendance_batches b on b.id=r.batch_id
      where r.employee_id=worker and r.work_date between first_day and last_day and r.status='confirmed'
        and (b.gps_verified or b.exception_status='approved')
        and not exists (select 1 from public.attendance_corrections c where c.employee_id=worker
          and c.site_id=r.site_id and c.work_date=r.work_date and c.event=r.event and c.status='approved')
    union all
    select x.work_date,x.site_id from (
      select distinct on(c.site_id,c.work_date,c.event) c.site_id,c.work_date,c.remove
      from public.attendance_corrections c where c.employee_id=worker and c.status='approved'
        and c.work_date between first_day and last_day
      order by c.site_id,c.work_date,c.event,c.reviewed_at desc nulls last,c.id
    ) x where not x.remove
  ), work as (
    select work_date,array_agg(distinct site_id order by site_id) as sites from evidence group by work_date
  )
  select d::date,coalesce(w.sites[1],(
    select t.from_site_id from public.employee_transfers t where t.employee_id=worker
      and t.from_site_id is distinct from t.to_site_id and (t.moved_at at time zone 'Asia/Dhaka')::date>d::date
    order by t.moved_at,t.id limit 1
  ),e.site_id),coalesce(cardinality(w.sites)>1,false)
  from public.employees e cross join generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') d
  left join work w on w.work_date=d::date where e.id=worker
$$;

create function payroll_private.calculation_inputs(actor uuid, site uuid, worker uuid, period date, cap payroll_private.capability)
returns jsonb language plpgsql stable set search_path = '' as $$
declare last_day date; first_day date; today date := (now() at time zone 'Asia/Dhaka')::date;
  employee public.employees%rowtype; evidence jsonb; anchor uuid; covered uuid[];
begin
  perform payroll_private.require_access(actor,site,cap);
  if period is null or extract(day from period)<>1 or period>date_trunc('month',today)::date then
    raise exception 'Choose a current or past payroll month.';
  end if;
  select * into employee from public.employees e where e.id=worker;
  if not found then raise exception 'Employee is unavailable for payroll.'; end if;
  last_day := (period + interval '1 month - 1 day')::date;
  first_day := greatest(period,employee.joining_date);
  select l.site_id into anchor from payroll_private.liabilities l where l.employee_id=worker and l.month=period;
  if anchor is null then
    select d.day_site into anchor from payroll_private.day_sites(worker,first_day,last_day) d order by d.day limit 1;
  end if;
  select array_agg(distinct x.site_id order by x.site_id) into covered from (
    select day_site as site_id from payroll_private.day_sites(worker,first_day,last_day)
    union all select anchor
    union all select r.site_id from public.attendance_records r
      where r.employee_id=worker and r.work_date between first_day and last_day and r.status in ('confirmed','pending')
    union all select c.site_id from public.attendance_corrections c
      where c.employee_id=worker and c.work_date between first_day and last_day and c.status in ('approved','pending')
    union all select a.site_id from payroll_private.adjustments a where a.employee_id=worker and a.month=period
    union all select a.site_id from payroll_private.advances a join payroll_private.repayments r on r.advance_id=a.id
      where a.employee_id=worker and r.month=period
  ) x where x.site_id is not null;
  if first_day>last_day or not coalesce(site=any(covered),false) or
    not payroll_private.can_scope(actor,anchor,covered,cap) then
    raise exception 'Payroll access is required for all sites contributing to this employee and month.' using errcode='42501';
  end if;

  with days as (
    select * from payroll_private.day_sites(worker,first_day,least(last_day,today))
  ), source_events as (
    select r.site_id,r.work_date,r.event,r.recorded_at as event_time,r.id,0 as priority,r.recorded_at as decided
    from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
    where r.employee_id=worker and r.site_id=any(covered) and r.work_date between first_day and last_day
      and r.status='confirmed' and (b.gps_verified or b.exception_status='approved')
    union all
    select c.site_id,c.work_date,c.event,case when not c.remove then c.proposed_time end,c.id,1,c.reviewed_at
    from public.attendance_corrections c where c.employee_id=worker and c.site_id=any(covered)
      and c.work_date between first_day and last_day and c.status='approved'
  ), events as (
    select distinct on(site_id,work_date,event) * from source_events
    order by site_id,work_date,event,priority desc,decided desc nulls last,id
  ), day_inputs as (
    select d.day, jsonb_build_object(
      'date',d.day,'siteId',d.day_site,'collision',d.collision,
      'payrollPolicy',case when pp.id is not null then to_jsonb(pp) || jsonb_build_object('overtime_fixed',pp.overtime_fixed::text) end,'attendancePolicy',coalesce(sp.policy,s.policy),
      'workingDays',coalesce(sp.working_days,s.working_days),'attendancePolicyId',sp.id,
      'events', coalesce((select jsonb_object_agg(v.event,v.event_time order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'{}'),
      'evidence', coalesce((select jsonb_agg(jsonb_build_array(v.event,v.id,v.priority) order by v.event) from events v where v.work_date=d.day and v.site_id=d.day_site),'[]'),
      'holidays',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'kind',h.kind) order by h.id)
        from public.holidays h where h.day=d.day and (h.site_id=d.day_site or h.site_id is null)),'[]'),
      'leave',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'type',l.leave_type,'halfDay',l.half_day) order by l.id)
        from public.leave_requests l where l.site_id=d.day_site and l.employee_id=worker and
          l.status='approved' and d.day between l.start_date and l.end_date),'[]'),
      'overtime', (select jsonb_build_object('id',o.id,'status',o.status,'minutes',o.minutes)
        from public.overtime_approvals o where o.site_id=d.day_site and o.employee_id=worker and o.work_date=d.day),
      'pending', exists(select from public.attendance_records r join public.attendance_batches b on b.id=r.batch_id
        where r.employee_id=worker and r.work_date=d.day and
          (r.status='pending' or (r.status='confirmed' and not b.gps_verified and b.exception_status is distinct from 'approved'
            and not exists(select from events v where v.work_date=r.work_date and v.site_id=d.day_site and v.event=r.event and v.priority=1))))
        or exists(select from public.attendance_corrections c where c.employee_id=worker
          and c.work_date=d.day and c.status='pending')
    ) as item
    from days d join public.sites s on s.id=d.day_site
    left join lateral (
      select p.id,p.policy,p.working_days from public.site_policy_versions p where p.site_id=d.day_site
      order by (p.effective_from<=d.day) desc,
        case when p.effective_from<=d.day then p.effective_from end desc,
        p.effective_from,p.created_at desc,p.id limit 1
    ) sp on true
    left join lateral (
      select * from payroll_private.policies p where p.site_id=d.day_site and p.effective_from<=d.day
      order by p.effective_from desc limit 1
    ) pp on true
  )
  select jsonb_build_object(
    'employeeId',worker,'siteId',anchor,'scope',covered,'month',period,'today',today,
    'calendarDays',extract(day from last_day),'firstDay',first_day,'lastDay',last_day,
    'versions',coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object(
        'monthly_basic',v.monthly_basic::text,'hourly_rate',v.hourly_rate::text,'daily_rate',v.daily_rate::text,
        'overtime_rate',v.overtime_rate::text) order by v.effective_from,v.id)
      from payroll_private.structures v where v.employee_id=worker and v.site_id=any(covered) and v.effective_from<=last_day),'[]'),
    'days',coalesce((select jsonb_agg(i.item order by i.day) from day_inputs i),'[]'),
    'adjustments',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'siteId',a.site_id,'kind',a.kind,'amount',a.amount::text,'reason',a.reason) order by a.id)
      from payroll_private.adjustments a where a.site_id=any(covered) and a.employee_id=worker and a.month=period),'[]'),
    'repayments',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'advanceId',a.id,'siteId',a.site_id,'kind','advance','amount',r.amount::text,'reason','Salary advance repayment') order by r.id)
      from payroll_private.repayments r join payroll_private.advances a on a.id=r.advance_id
      where a.site_id=any(covered) and a.employee_id=worker and r.month=period and r.liability_id is null),'[]'),
    'allocations',coalesce((select jsonb_agg(jsonb_build_object('projectId',a.project_id,'method',a.method,'weight',a.weight::text) order by a.project_id)
      from payroll_private.allocations a join payroll_private.liabilities l on l.id=a.liability_id
      where l.site_id=anchor and l.employee_id=worker and l.month=period),'[]')
  ) into evidence;
  return evidence;
end $$;

create function payroll_private.store_calculation(actor uuid, site uuid, worker uuid, period date,
  fingerprint text, result jsonb, approve boolean, expected_revision integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare source jsonb; existing payroll_private.liabilities%rowtype; payable bigint := (result->>'net')::bigint; next_revision integer; anchor uuid; covered uuid[];
begin
  perform payroll_private.require_access(actor,site,case when approve then 'approve' else 'generate' end::payroll_private.capability);
  perform payroll_private.lock_month(worker,period);
  select * into existing from payroll_private.liabilities l where l.employee_id=worker and l.month=period for update;
  source := payroll_private.calculation_inputs(actor,site,worker,period,case when approve then 'approve' else 'generate' end::payroll_private.capability);
  if existing.id is not null and existing.status<>'draft' then raise exception 'Payroll is locked.'; end if;
  anchor := (source->>'siteId')::uuid;
  covered := array(select value::uuid from jsonb_array_elements_text(source->'scope'));
  if approve and exists(select 1 from jsonb_array_elements(source->'allocations') a
    where not payroll_private.can(actor,(a->>'projectId')::uuid,'approve')) then
    raise exception 'Approval access is required for each allocation project.' using errcode='42501';
  end if;

  if fingerprint is distinct from md5(source::text) then raise exception 'Payroll inputs changed. Recalculate and review again.'; end if;
  if payable is null or jsonb_typeof(result->'issues') is distinct from 'array' then raise exception 'Invalid server calculation.'; end if;

  if approve then
    if existing.id is null or existing.revision is distinct from expected_revision or existing.input_hash is distinct from fingerprint
      or existing.calculation is distinct from result then
      raise exception 'Recalculate and review the current draft before approving.';
    end if;
    if exists(select 1 from jsonb_array_elements(source->'days') d where d->'payrollPolicy'->>'confirmed_at' is null or (d->>'collision')::boolean) or
      (source->>'today')::date<=(source->>'lastDay')::date or
      jsonb_array_length(source->'days')<>(source->>'lastDay')::date-(source->>'firstDay')::date+1 or
      jsonb_array_length(result->'issues')<>0 or payable<0 then
      raise exception 'Resolve payroll issues and confirm the payroll policy before approval.';
    end if;
    perform 1 from payroll_private.advances a
      where exists(select from jsonb_array_elements(source->'repayments') r where a.id=(r->>'advanceId')::uuid)
      order by a.id for update;
    if exists (
      select from payroll_private.advances a
      where exists(select from jsonb_array_elements(source->'repayments') r where a.id=(r->>'advanceId')::uuid)
        and a.amount<(select coalesce(sum(r.amount),0) from payroll_private.repayments r where r.advance_id=a.id)
    ) then raise exception 'An advance deduction exceeds the advance balance.'; end if;
    insert into payroll_private.snapshots(liability_id,revision,evidence,calculation,approved_by)
      values(existing.id,existing.revision,source,result,actor);
    update payroll_private.repayments p set liability_id=existing.id,posted_by=store_calculation.actor,posted_at=now()
      where p.id in (select (r->>'id')::uuid from jsonb_array_elements(source->'repayments') r) and p.liability_id is null;
    update payroll_private.liabilities set status=case when payable=0 then 'paid' else 'approved' end,
      calculation=result,net=payable,scope_sites=covered,actor=store_calculation.actor,updated_at=now() where id=existing.id;
    perform payroll_private.audit_event(anchor,actor,'payroll_approved',existing.id);
    return jsonb_build_object('id',existing.id,'revision',existing.revision);
  end if;

  if existing.id is not null and existing.input_hash=fingerprint and existing.calculation=result then
    return jsonb_build_object('id',existing.id,'revision',existing.revision);
  end if;
  insert into payroll_private.periods(site_id,month,actor) values(anchor,period,actor) on conflict do nothing;
  insert into payroll_private.liabilities(employee_id,site_id,month,input_hash,calculation,net,actor,scope_sites)
    values(worker,anchor,period,fingerprint,result,payable,actor,covered)
  on conflict(employee_id,month) do update set
    revision=payroll_private.liabilities.revision+1,input_hash=excluded.input_hash,calculation=excluded.calculation,
    net=excluded.net,scope_sites=excluded.scope_sites,actor=excluded.actor,updated_at=now()
  returning id,revision into existing.id,next_revision;
  perform payroll_private.audit_event(anchor,actor,'payroll_calculated',existing.id);
  return jsonb_build_object('id',existing.id,'revision',next_revision);
end $$;

create function public.payroll_store(site uuid, worker uuid, period date, fingerprint text, result jsonb,
  approve boolean, expected_revision integer, actor uuid)
returns jsonb language sql set search_path = '' as $$
  select payroll_private.store_calculation(actor,site,worker,period,fingerprint,result,approve,expected_revision)
$$;
revoke all on function public.payroll_store(uuid,uuid,date,text,jsonb,boolean,integer,uuid) from public,anon,authenticated;
grant execute on function public.payroll_store(uuid,uuid,date,text,jsonb,boolean,integer,uuid) to service_role;
grant execute on function payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer) to service_role;

-- Both the visible list and filtered bulk generation consume this roster.
create function payroll_private.roster(actor uuid, site uuid, period date, team uuid, category_filter text, needle text)
returns table(id uuid,full_name text,employee_code text,designation text,team_id uuid,liability_id uuid,status text,revision integer,net text,paid text,category text)
language sql stable set search_path='' as $$
  with candidates as (
    select e.id from public.employees e where e.site_id=site and e.status='active'
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and t.from_site_id is distinct from t.to_site_id
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=period
      and (t.moved_at at time zone 'Asia/Dhaka')::date<(period+interval '1 month')::date
    union
    select t.employee_id from public.employee_transfers t where t.from_site_id=site
      and (t.moved_at at time zone 'Asia/Dhaka')::date>=(period+interval '1 month')::date
      and not exists (select 1 from public.employee_transfers prior where prior.employee_id=t.employee_id
        and prior.from_site_id is distinct from prior.to_site_id and prior.moved_at<t.moved_at
        and (prior.moved_at at time zone 'Asia/Dhaka')::date>=period)
    union
    select r.employee_id from public.attendance_records r where r.site_id=site and r.work_date>=period
      and r.work_date<(period+interval '1 month')::date and r.status in ('confirmed','pending')
    union
    select c.employee_id from public.attendance_corrections c where c.site_id=site and c.work_date>=period
      and c.work_date<(period+interval '1 month')::date and c.status='approved'
    union
    select l.employee_id from payroll_private.liabilities l where l.month=period and (l.site_id=site or site=any(l.scope_sites))
      and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  )
  select e.id,e.full_name,e.employee_code,e.designation,e.team_id,l.id,l.status,l.revision,
    l.net::text,l.paid::text,salary.category
  from candidates c join public.employees e on e.id=c.id
  left join payroll_private.liabilities l on l.employee_id=e.id and l.month=period and
    (l.site_id=site or site=any(l.scope_sites)) and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'view')
  left join lateral (
    select s.category from payroll_private.structures s where s.site_id=site and s.employee_id=e.id
      and s.effective_from<(period+interval '1 month')::date order by s.effective_from desc limit 1
  ) salary on true
  where (e.joining_date is null or e.joining_date<(period+interval '1 month')::date or l.id is not null)
    and (team is null or e.team_id=team) and (category_filter is null or salary.category=category_filter)
    and (needle='' or strpos(lower(e.full_name),lower(needle))>0 or strpos(lower(e.employee_code),lower(needle))>0)
$$;

create function payroll_private.register(actor uuid, site uuid, period date, kind text, worker uuid, exporting boolean, page_offset integer)
returns jsonb language sql stable set search_path='' as $$
  with allowed as (
    select l.* from payroll_private.liabilities l
    where l.status<>'draft'
      and (l.month=period or (kind='history' and l.month between (period-interval '11 months')::date and period))
      and (worker is null or l.employee_id=worker)
      and (l.site_id=site or site=any(l.scope_sites) or kind='projects')
      and payroll_private.can_scope(actor,l.site_id,l.scope_sites,'reports')
      and (not exporting or payroll_private.can_scope(actor,l.site_id,l.scope_sites,'export'))
  ), day_lines as (
    select l.id,l.employee_id,d
    from allowed l cross join lateral jsonb_array_elements(coalesce(l.calculation->'days','[]')) d
    where kind in ('hours','overtime','allowances','deductions')
      and coalesce((d->>'siteId')::uuid,l.site_id)=site
  ), register as (
    select l.employee_id,(l.d->>'date')::date as event_date,l.d->>'status' as detail,
      null::text as amount,l.d->>'actualMinutes' as units,l.d->>'payableMinutes' as note,l.id::text as reference
    from day_lines l where kind='hours'
    union all
    select l.employee_id,(l.d->>'date')::date,'Payable overtime',l.d->>'overtimeEarnings',
      l.d->>'payableOvertimeMinutes',l.d->>'eligibleOvertimeMinutes',l.id::text
    from day_lines l where kind='overtime' and (l.d->>'eligibleOvertimeMinutes')::integer+(l.d->>'payableOvertimeMinutes')::integer>0
    union all
    select l.employee_id,(l.d->>'date')::date,entry->>'id',entry->>'amount',null,null,l.id::text
    from day_lines l cross join lateral jsonb_array_elements(coalesce(l.d->'allowances','[]')) entry
    where kind='allowances' and (entry->>'amount')::numeric <> 0
    union all
    select l.employee_id,(l.d->>'date')::date,'Absence',l.d->>'absenceDeduction',null,null,l.id::text
    from day_lines l where kind='deductions' and (l.d->>'absenceDeduction')::numeric<>0
    union all
    select a.employee_id,a.month,case when a.kind='allowance' then 'One-time allowance' else 'Other deduction' end,
      a.amount::text,null,a.reason,a.id::text
    from payroll_private.adjustments a join allowed l on l.employee_id=a.employee_id and l.month=a.month
    where a.site_id=site and ((kind='allowances' and a.kind='allowance') or (kind='deductions' and a.kind='deduction'))
      and l.status<>'historical'
    union all
    select a.employee_id,a.issued_on,'Issued advance',a.amount::text,null,a.reason,a.id::text
    from payroll_private.advances a where kind='advances' and a.site_id=site
      and a.issued_on>=period and a.issued_on<(period+interval '1 month')::date
      and (worker is null or a.employee_id=worker)
    union all
    select a.employee_id,r.month,case when r.liability_id is null then 'Scheduled repayment' else 'Posted repayment' end,
      r.amount::text,null,null,r.id::text
    from payroll_private.repayments r join payroll_private.advances a on a.id=r.advance_id
    left join allowed l on l.id=r.liability_id
    where a.site_id=site and r.month=period and (worker is null or a.employee_id=worker)
      and ((kind='advances' and (r.liability_id is null or l.id is not null)) or (kind='deductions' and l.id is not null))
    union all
    select l.employee_id,p.paid_on,case when p.reverses is null then p.method else 'Payment reversal' end,
      (case when p.reverses is null then p.amount::numeric else -p.amount::numeric end)::text,null,
      p.notes,p.reference
    from allowed l join payroll_private.payments p on p.liability_id=l.id
    where kind='payments' and l.site_id=site
    union all
    select l.employee_id,l.month,'Allocated expense',a->>'amount',null,coalesce(l.calculation->>'allocationBasis','Recorded'),l.id::text
    from allowed l cross join lateral jsonb_array_elements(coalesce(l.calculation->'allocations','[]')) a
    where kind='projects' and a->>'projectId'=site::text
    union all
    select l.employee_id,l.month,'Unallocated site expense',l.calculation->>'gross',null,null,l.id::text
    from allowed l where kind='projects' and l.site_id=site and l.status<>'historical'
      and jsonb_array_length(coalesce(l.calculation->'allocations','[]'))=0
    union all
    select l.employee_id,l.month+(h.position::int-1),'Imported hours',null,
      round((h.value#>>'{}')::numeric*60)::text,null,l.id::text
    from allowed l cross join lateral jsonb_array_elements(coalesce(l.calculation->'dailyHours','[]'))
      with ordinality h(value,position)
    where kind='hours' and l.status='historical' and l.site_id=site
      and jsonb_typeof(h.value)='number' and l.month+(h.position::int-1)<(l.month+interval '1 month')::date
    union all
    select l.employee_id,l.month,h.label,l.calculation->>h.field,null,'Imported history',l.id::text
    from allowed l cross join (values ('allowances','food','Food allowance'),('allowances','mobile','Mobile allowance'),
      ('allowances','other','Other allowance'),('deductions','absence','Absence'),
      ('deductions','deductions','Other deduction'),('deductions','advance','Advance deduction')) h(report,field,label)
    where kind=h.report and l.status='historical' and l.site_id=site and l.calculation->>h.field is not null
    union all
    select l.employee_id,l.month,l.status,l.net::text,null,
      case when l.status='historical' then 'Imported history' else 'Approved payroll' end,l.id::text
    from allowed l where kind='history' and (l.site_id=site or worker is not null)
  )
  select coalesce(jsonb_agg(to_jsonb(result) order by result.event_date,result.employee_code,result.reference,result.detail,result.note,result.amount),'[]')
  from (
    select e.full_name,e.employee_code,r.event_date,r.detail,r.amount,r.units,r.note,r.reference
    from register r join public.employees e on e.id=r.employee_id
    order by r.event_date,e.employee_code,r.reference,r.detail,r.note,r.amount
    limit 100 offset page_offset
  ) result
$$;

create function payroll_private.route(site uuid, operation text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  actor_id uuid := auth.uid();
  worker uuid := nullif(payload->>'employeeId','')::uuid;
  period date := nullif(payload->>'month','')::date;
  today date := (now() at time zone 'Asia/Dhaka')::date;
  item_id uuid; generated uuid; project uuid; target_user uuid; source jsonb; item jsonb;
  liability payroll_private.liabilities%rowtype; advance payroll_private.advances%rowtype; payment payroll_private.payments%rowtype;
  capability payroll_private.capability;
  granted_capability payroll_private.capability;
  amount bigint; gross bigint; paid_value bigint; amount_sum numeric; input_mode text;
  selected_count integer := 0; page_offset integer := greatest(0,least(coalesce((payload->>'offset')::integer,0),100000));
  line_search text := left(coalesce(payload->>'search',''),100);
  team_filter uuid := nullif(payload->>'team','')::uuid;
  category_filter text := nullif(payload->>'category','');
begin
  if operation='access' then
    return jsonb_build_object('developer',coalesce(public.has_role(actor_id,'developer'),false),
      'capabilities',coalesce((select jsonb_agg(c) from unnest(enum_range(null::payroll_private.capability)) c
        where payroll_private.can(actor_id,site,c)),'[]'));
  end if;
  if operation='grant' then
    if not coalesce(public.has_role(actor_id,'developer'),false) then
      raise exception 'Only an active Developer can manage salary grants.' using errcode='42501';
    end if;
    target_user := (payload->>'userId')::uuid;
    granted_capability := (payload->>'capability')::payroll_private.capability;
    if (payload->>'enabled')::boolean then
      insert into payroll_private.grants(user_id,site_id,capability,granted_by) values(target_user,site,granted_capability,actor_id)
        on conflict (user_id,site_id,capability) do nothing;
    else
      delete from payroll_private.grants g where g.user_id=target_user and g.site_id=site and g.capability=granted_capability;
    end if;
    perform payroll_private.audit_event(site,actor_id,'capability_changed',target_user,
      jsonb_build_object('capability',granted_capability,'enabled',(payload->>'enabled')::boolean));
    return jsonb_build_object('ok',true);
  end if;

  capability := case operation
    when 'bulk_roster' then 'generate' when 'list' then 'view' when 'employee' then 'view' when 'policy_list' then 'view' when 'overview' then 'view'
    when 'structure' then 'structures' when 'policy' then 'policies'
    when 'adjustment' then 'adjustments' when 'amend' then 'adjustments' when 'allocate' then 'adjustments'
    when 'advance' then 'advances' when 'repayment' then 'advances'
    when 'payment' then 'payments' when 'reverse_payment' then 'payments'
    when 'inputs' then case when payload->>'approve'='true' then 'approve' else 'generate' end
    when 'import' then 'import' when 'report' then 'reports' when 'export' then 'export'
    else null end;
  if capability is null then raise exception 'Unknown payroll operation.'; end if;
  perform payroll_private.require_access(actor_id,site,capability);

  if operation='inputs' then
    source := payroll_private.calculation_inputs(actor_id,site,worker,period,capability);
    return jsonb_build_object('evidence',source,'fingerprint',md5(source::text));
  elsif operation='overview' then
    return (select jsonb_build_object(
      'workers',count(*),'drafts',count(*) filter(where l.status='draft'),
      'estimated',coalesce(sum(l.net) filter(where l.status='draft'),0)::text,
      'payable',coalesce(sum(l.net) filter(where l.status in ('approved','partially_paid','paid')),0)::text,
      'paid',coalesce(sum(l.paid),0)::text,
      'outstanding',coalesce(sum(l.net-l.paid) filter(where l.status in ('approved','partially_paid','paid')),0)::text,
      'projectExpense',case when payroll_private.can(actor_id,site,'reports') then (
        select coalesce(sum(case
          when jsonb_typeof(x.calculation->'allocations')='array' and jsonb_array_length(x.calculation->'allocations')>0 then
            coalesce((select sum((a->>'amount')::numeric) from jsonb_array_elements(x.calculation->'allocations') a where a->>'projectId'=site::text),0)
          when x.site_id=site then coalesce((x.calculation->>'gross')::numeric,0)
          else 0 end),0)::text
        from payroll_private.liabilities x where x.month=period and x.status in ('approved','partially_paid','paid')
      ) end
    ) from payroll_private.liabilities l where l.site_id=site and l.month=period and payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'view'));
  elsif operation='list' then
    return jsonb_build_object('workers',coalesce((
      select jsonb_agg(to_jsonb(e) order by e.full_name,e.id) from (
        select * from payroll_private.roster(actor_id,site,period,team_filter,category_filter,line_search)
        order by full_name,id limit 100 offset page_offset
      ) e
    ),'[]'));
  elsif operation='bulk_roster' then
    return coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from (
      select r.id,r.employee_code from payroll_private.roster(actor_id,site,period,team_filter,category_filter,line_search) r
      where (r.status is null or r.status='draft') and r.id > coalesce((payload->>'after')::uuid,'00000000-0000-0000-0000-000000000000')
      order by r.id limit 100
    ) e),'[]');
  elsif operation='employee' then
    if not exists(select from public.employees e where e.id=worker and e.site_id=site) and
      not exists(select from payroll_private.liabilities l where l.employee_id=worker and (l.site_id=site or site=any(l.scope_sites)) and payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'view')) and
      not exists(select from payroll_private.structures s where s.employee_id=worker and s.site_id=site) then
      raise exception 'Employee is unavailable for payroll at this site.';
    end if;
    return jsonb_build_object(
      'liabilities',coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('net',l.net::text,'paid',l.paid::text) order by l.month desc,l.id)
        from (select * from payroll_private.liabilities x where x.employee_id=worker and (x.site_id=site or site=any(x.scope_sites))
          and payroll_private.can_scope(actor_id,x.site_id,x.scope_sites,'view')
          and (period is null or x.month=period) order by x.month desc limit 36) l),'[]'),
      'structures',coalesce((select jsonb_agg(to_jsonb(s) || jsonb_build_object(
        'monthly_basic',s.monthly_basic::text,'hourly_rate',s.hourly_rate::text,'daily_rate',s.daily_rate::text,
        'overtime_rate',s.overtime_rate::text) order by s.effective_from desc)
        from payroll_private.structures s where s.employee_id=worker and s.site_id=site),'[]'),
      'adjustments',coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('amount',a.amount::text) order by a.created_at desc)
        from payroll_private.adjustments a where a.employee_id=worker and a.site_id=site and a.month=period),'[]'),
      'advances',coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('amount',a.amount::text,'balance',
        (a.amount - coalesce((select sum(r.amount) from payroll_private.repayments r where r.advance_id=a.id and r.liability_id is not null),0))::text,
        'repayments',coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object('amount',r.amount::text) order by r.month)
          from payroll_private.repayments r where r.advance_id=a.id),'[]')) order by a.issued_on desc,a.id)
        from payroll_private.advances a where a.employee_id=worker and a.site_id=site),'[]'),
      'payments',coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('amount',p.amount::text) order by p.created_at desc,p.id)
        from payroll_private.payments p join payroll_private.liabilities l on l.id=p.liability_id
        where l.employee_id=worker and (l.site_id=site or site=any(l.scope_sites)) and l.month=period
          and payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'view')),'[]'),
      'allocations',coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('weight',a.weight::text) order by a.project_id)
        from payroll_private.allocations a join payroll_private.liabilities l on l.id=a.liability_id
        where l.employee_id=worker and (l.site_id=site or site=any(l.scope_sites)) and l.month=period
          and payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'view')),'[]'));
  elsif operation in ('report','export') then
    if operation='export' then
      perform payroll_private.require_access(actor_id,site,'reports');
      perform payroll_private.audit_event(site,actor_id,'payroll_export',null,jsonb_build_object('month',period,'offset',page_offset,'employeeId',worker));
    end if;
    input_mode := coalesce(payload->>'kind','summary');
    if input_mode in ('hours','overtime','advances','allowances','deductions','payments','projects','history') then
      return payroll_private.register(actor_id,site,period,input_mode,worker,operation='export',page_offset);
    elsif input_mode<>'summary' then raise exception 'Unknown salary report.'; end if;
    return coalesce((select jsonb_agg(to_jsonb(q) order by q.full_name,q.id) from (
      select e.full_name,e.employee_code,e.designation,l.id,l.employee_id,l.month,l.status,
        l.net::text,l.paid::text,l.calculation,
        (select v.category from payroll_private.structures v where v.employee_id=l.employee_id and
          v.site_id=l.site_id and v.effective_from<(l.month+interval '1 month')::date
          order by v.effective_from desc limit 1) category
      from payroll_private.liabilities l join public.employees e on e.id=l.employee_id
      where (l.site_id=site or (worker is not null and site=any(l.scope_sites))) and l.month=period and l.status<>'draft' and (worker is null or l.employee_id=worker)
        and payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'reports')
        and (operation<>'export' or payroll_private.can_scope(actor_id,l.site_id,l.scope_sites,'export'))
        and (team_filter is null or e.team_id=team_filter)
        and (payload->>'paymentStatus' is null or l.status=payload->>'paymentStatus')
        and (category_filter is null or category_filter=(
          select v.category from payroll_private.structures v where v.employee_id=l.employee_id and
            v.site_id=l.site_id and v.effective_from<(l.month+interval '1 month')::date
          order by v.effective_from desc limit 1))
      order by e.full_name,l.id limit 100 offset page_offset
    ) q),'[]');
  elsif operation='policy_list' then
    return coalesce((select jsonb_agg(to_jsonb(p) order by p.effective_from desc) from payroll_private.policies p
      where p.site_id=site),'[]');
  elsif operation='structure' then
    return jsonb_build_object('id',payroll_private.new_structure(actor_id,site,payload));
  elsif operation='policy' then
    item_id := nullif(payload->>'id','')::uuid;
    if item_id is not null then
      perform payroll_private.require_access(actor_id,site,'approve');
      update payroll_private.policies p set confirmed_by=actor_id,confirmed_at=now()
        where p.id=item_id and p.site_id=site and p.confirmed_at is null;
      if not found then raise exception 'Draft policy is no longer available.'; end if;
      perform payroll_private.audit_event(site,actor_id,'policy_confirmed',item_id);
    else
      insert into payroll_private.policies(site_id,effective_from,pay_leave,pay_holidays,pay_additional,overtime_basis,
        approval_required,overtime_fixed,overtime_bps,actor)
      values(site,(payload->>'effectiveFrom')::date,(payload->>'payLeave')::boolean,(payload->>'payHolidays')::boolean,
        (payload->>'payAdditional')::boolean,payload->>'overtimeBasis',(payload->>'approvalRequired')::boolean,
        case when payload->>'fixed' is not null then payroll_private.amount(payload->>'fixed') end,(payload->>'bps')::integer,actor_id)
      returning id into item_id;
      perform payroll_private.audit_event(site,actor_id,'policy_drafted',item_id);
    end if;
    return jsonb_build_object('id',item_id);
  elsif operation='adjustment' then
    perform payroll_private.require_worker(worker,site);
    perform payroll_private.require_draft(worker,period,site);
    item_id := (payload->>'id')::uuid;
    insert into payroll_private.adjustments(id,employee_id,site_id,month,kind,amount,reason,actor)
      values(item_id,worker,site,period,payload->>'kind',payroll_private.amount(payload->>'amount'),btrim(payload->>'reason'),actor_id);
  elsif operation='amend' then
    perform payroll_private.require_access(actor_id,site,'approve');
    item_id := (payload->>'id')::uuid;
    select * into liability from payroll_private.liabilities l
      where l.id=(payload->>'liabilityId')::uuid and (l.site_id=site or site=any(l.scope_sites)) for update;
    if not found or liability.status not in ('approved','partially_paid','paid')
      or liability.revision is distinct from (payload->>'revision')::integer then
      raise exception 'Refresh the approved payroll revision before posting an amendment.';
    end if;
    if not payroll_private.can_scope(actor_id,liability.site_id,liability.scope_sites,'adjustments') or
       not payroll_private.can_scope(actor_id,liability.site_id,liability.scope_sites,'approve') then
      raise exception 'Payroll capability is required for all contributing sites.' using errcode='42501';
    end if;
    amount := payroll_private.amount(payload->>'amount');
    input_mode := payload->>'kind';
    if input_mode is null or input_mode not in ('allowance','deduction') then raise exception 'Choose an allowance or deduction.'; end if;
    paid_value := liability.net + case when input_mode='allowance' then amount else -amount end;
    if paid_value<liability.paid then raise exception 'The revised payable cannot be below recorded payments.'; end if;
    insert into payroll_private.adjustments(id,employee_id,site_id,month,kind,amount,reason,actor)
      values(item_id,liability.employee_id,liability.site_id,liability.month,input_mode,amount,btrim(payload->>'reason'),actor_id);
    source := liability.calculation || jsonb_build_object('net',paid_value::text);
    if input_mode='allowance' then
      source := source || jsonb_build_object('gross',((source->>'gross')::bigint+amount)::text,
        'allowances',((source->>'allowances')::bigint+amount)::text);
      if source->>'allocationBasis' in ('percentage','hours') then
        if exists(select from payroll_private.allocations a where a.liability_id=liability.id and
          (not payroll_private.can(actor_id,a.project_id,'approve') or not payroll_private.can(actor_id,a.project_id,'adjustments'))) then
          raise exception 'Amendment access is required for every allocation project.' using errcode='42501';
        end if;
        with weights as (
          select a.project_id,a.weight,sum(a.weight) over() as total from payroll_private.allocations a where a.liability_id=liability.id
        ), base as (
          select project_id,div((source->>'gross')::numeric*weight,total) as share,
            mod((source->>'gross')::numeric*weight,total) as residue from weights
        ), apportioned as (
          select project_id,share + case when row_number() over(order by residue desc,project_id) <=
            (source->>'gross')::numeric-sum(share) over() then 1 else 0 end as share from base
        )
        select source || jsonb_build_object('allocations',jsonb_agg(jsonb_build_object(
          'projectId',project_id,'amount',share::text) order by project_id)) into source from apportioned;
      else
        if nullif(payload->>'projectId','') is null and
          (cardinality(liability.scope_sites)>1 or jsonb_array_length(coalesce(source->'allocations','[]'))>1) then
          raise exception 'Select the project that should receive the additional expense.';
        end if;
        project := coalesce(nullif(payload->>'projectId','')::uuid,liability.site_id);
        if not (project=liability.site_id or project=any(liability.scope_sites) or
          exists(select from payroll_private.allocations a where a.liability_id=liability.id and a.project_id=project)) then
          raise exception 'Choose a contributing site or an approved project.';
        end if;
        perform payroll_private.require_access(actor_id,project,'adjustments');
        perform payroll_private.require_access(actor_id,project,'approve');
        -- Fixed allocations keep prior amounts. Book only the new expense to the selected project.
        with prior as (
          select (item->>'projectId')::uuid as project_id,(item->>'amount')::numeric as value
          from jsonb_array_elements(coalesce(source->'allocations','[]')) as item
          union all
          select liability.site_id,(liability.calculation->>'gross')::numeric
          where jsonb_array_length(coalesce(source->'allocations','[]'))=0
          union all select project,amount::numeric
        ), totals as (select project_id,sum(value) as value from prior group by project_id)
        select source || jsonb_build_object('allocations',jsonb_agg(jsonb_build_object(
          'projectId',project_id,'amount',value::text) order by project_id)) into source from totals;
      end if;
      if (select sum((item->>'amount')::numeric) from jsonb_array_elements(source->'allocations') item)
        is distinct from (source->>'gross')::numeric then raise exception 'Amended project expense does not balance.'; end if;

    else
      source := source || jsonb_build_object('deductions',((source->>'deductions')::bigint+amount)::text);
    end if;
    insert into payroll_private.snapshots(liability_id,revision,evidence,calculation,approved_by)
      select l.liability_id,l.revision+1,jsonb_build_object('priorRevision',l.revision,
        'adjustmentId',item_id,'reason',btrim(payload->>'reason')),source,actor_id
      from payroll_private.snapshots l where l.liability_id=liability.id and l.revision=liability.revision;
    if not found then raise exception 'The previous approval snapshot is missing.'; end if;
    update payroll_private.liabilities l set net=paid_value,calculation=source,revision=l.revision+1,
      status=case when paid_value=l.paid then 'paid' when l.paid>0 then 'partially_paid' else 'approved' end,
      actor=actor_id,updated_at=now() where l.id=liability.id;
  elsif operation='advance' then
    perform payroll_private.require_worker(worker,site);
    item_id := (payload->>'id')::uuid;
    if (payload->>'issuedOn')::date>today then raise exception 'Advance issue date cannot be in the future.'; end if;
    insert into payroll_private.advances(id,employee_id,site_id,issued_on,amount,reason,actor)
      values(item_id,worker,site,(payload->>'issuedOn')::date,payroll_private.amount(payload->>'amount'),btrim(payload->>'reason'),actor_id);
  elsif operation='repayment' then
    item_id := (payload->>'id')::uuid;
    perform payroll_private.require_draft(worker,period,site);
    select * into advance from payroll_private.advances a where a.id=(payload->>'advanceId')::uuid
      and a.employee_id=worker and a.site_id=site for update;
    if not found or period<date_trunc('month',advance.issued_on)::date then raise exception 'Advance is unavailable for this month.'; end if;
    amount := payroll_private.amount(payload->>'amount');
    if amount>(advance.amount - coalesce((select sum(r.amount) from payroll_private.repayments r where r.advance_id=advance.id),0))
      then raise exception 'Repayments would exceed the advance balance.'; end if;
    insert into payroll_private.repayments(id,advance_id,month,amount,actor) values(item_id,advance.id,period,amount,actor_id);
  elsif operation in ('payment','reverse_payment') then
    select * into liability from payroll_private.liabilities l where l.id=(payload->>'liabilityId')::uuid and (l.site_id=site or site=any(l.scope_sites)) for update;
    if not found or liability.status not in ('approved','partially_paid','paid') then raise exception 'Only approved payroll accepts payments.'; end if;
    item_id := (payload->>'id')::uuid;
    if not payroll_private.can_scope(actor_id,liability.site_id,liability.scope_sites,'payments') then
      raise exception 'Payroll payment access is required for all contributing sites.' using errcode='42501';
    end if;
    if operation='reverse_payment' and not payroll_private.can_scope(actor_id,liability.site_id,liability.scope_sites,'approve')
      then raise exception 'Approval access is required for reversal.' using errcode='42501'; end if;
    select * into payment from payroll_private.payments p where p.id=item_id and p.liability_id=liability.id;
    if found then
      if operation='payment' and payment.reverses is null and payment.amount=payroll_private.amount(payload->>'amount')
        and payment.paid_on=(payload->>'paidOn')::date and payment.method=payload->>'method'
        and payment.reference=btrim(payload->>'reference') and payment.notes=coalesce(payload->>'notes','') or
        operation='reverse_payment' and payment.reverses=(payload->>'paymentId')::uuid
        and payment.notes=btrim(payload->>'notes') then
        return jsonb_build_object('id',item_id,'duplicate',true);
      end if;
      raise exception 'This request key belongs to a different payment.';
    end if;
    if operation='payment' then
      amount := payroll_private.amount(payload->>'amount');
      if amount>liability.net-liability.paid or (payload->>'paidOn')::date>today or (payload->>'paidOn')::date<liability.month then
        raise exception 'Payment exceeds the outstanding balance or has an invalid date.';
      end if;
      insert into payroll_private.payments(id,liability_id,amount,paid_on,method,reference,notes,actor)
        values(item_id,liability.id,amount,(payload->>'paidOn')::date,payload->>'method',btrim(payload->>'reference'),
          coalesce(payload->>'notes',''),actor_id);
      paid_value := liability.paid+amount;
    else
      select * into payment from payroll_private.payments p where p.id=(payload->>'paymentId')::uuid
        and p.liability_id=liability.id and p.reverses is null;
      if not found or nullif(btrim(payload->>'notes'),'') is null then raise exception 'Select an original payment and enter a reversal reason.'; end if;
      insert into payroll_private.payments(id,liability_id,amount,paid_on,method,reference,notes,reverses,actor)
        values(item_id,liability.id,payment.amount,today,payment.method,payment.reference,btrim(payload->>'notes'),payment.id,actor_id);
      paid_value := liability.paid-payment.amount;
    end if;
    update payroll_private.liabilities l set paid=paid_value,updated_at=now(),
      status=case when paid_value=l.net then 'paid' when paid_value>0 then 'partially_paid' else 'approved' end where l.id=liability.id;
  elsif operation='allocate' then
    perform payroll_private.require_draft(worker,period,site);
    select * into liability from payroll_private.liabilities l where l.employee_id=worker and l.month=period and l.site_id=site for update;
    if not found then raise exception 'Generate a draft before allocating project costs.'; end if;
    if not payroll_private.can_scope(actor_id,liability.site_id,liability.scope_sites,'adjustments') then
      raise exception 'Payroll access is required for all contributing sites.' using errcode='42501';
    end if;
    source := payload->'rows';
    if jsonb_typeof(source) is distinct from 'array' or jsonb_array_length(source)>30 then raise exception 'Invalid allocation list.'; end if;
    input_mode := payload->>'method';
    if input_mode is null or input_mode not in ('fixed','percentage','hours') then raise exception 'Unknown allocation basis.'; end if;
    delete from payroll_private.allocations a where a.liability_id=liability.id;
    amount_sum := 0;
    for item in select value from jsonb_array_elements(source) loop
      project := (item->>'projectId')::uuid;
      perform payroll_private.require_access(actor_id,project,'adjustments');
      amount := payroll_private.amount(item->>'weight');
      amount_sum := amount_sum+amount;
      insert into payroll_private.allocations(liability_id,project_id,method,weight,actor)
        values(liability.id,project,input_mode,amount,actor_id);
    end loop;
    if jsonb_array_length(source)>0 and
      ((input_mode='percentage' and amount_sum<>10000) or
       (input_mode='fixed' and amount_sum<>(liability.calculation->>'gross')::bigint)) then
      raise exception 'Allocations must match gross expense or total 100 percent.';
    end if;
    item_id := liability.id;
  elsif operation='import' then
    input_mode := payload->>'mode';
    source := payload->'rows';
    if input_mode is null or input_mode not in ('structures','historical') or jsonb_typeof(source) is distinct from 'array'
      or jsonb_array_length(source) not between 1 and 2000 or payload->>'reviewed' is distinct from 'true' then
      raise exception 'Confirm a reviewed import of 1 to 2,000 rows.';
    end if;
    if input_mode='historical' and (period is null or extract(day from period)<>1 or (period+interval '1 month')::date>today) then
      raise exception 'Historical payroll requires a closed month.';
    end if;
    if input_mode='structures' then perform payroll_private.require_access(actor_id,site,'structures'); end if;
    insert into payroll_private.imports(site_id,fingerprint,mode,target,evidence,actor)
      values(site,payload->>'fingerprint',input_mode,case when input_mode='structures' then date '0001-01-01' else period end,
        jsonb_build_object('rows',source,'reviewed',true),actor_id) returning id into item_id;
    for item in select value from jsonb_array_elements(source) order by value->>'employeeId' loop
      worker := (item->>'employeeId')::uuid;
      perform payroll_private.require_worker(worker,site);
      if not exists(select from public.employees e where e.id=worker and lower(e.employee_code)=lower(btrim(item->>'code')))
        and item->>'matchConfirmed' is distinct from 'true' then raise exception 'Confirm employee matches without a matching code.'; end if;
      if input_mode='structures' then
        perform payroll_private.new_structure(actor_id,site,item);
      else
        perform payroll_private.lock_month(worker,period);
        gross := payroll_private.amount(item->>'gross');
        amount := payroll_private.amount(item->>'net');
        if amount>gross then raise exception 'Historical payable cannot exceed gross.'; end if;
        foreach line_search in array array['basic','food','mobile','other','absence','deductions','advance'] loop
          if item->>line_search is not null then perform payroll_private.amount(item->>line_search); end if;
        end loop;
        if item ? 'dailyHours' then
          if jsonb_typeof(item->'dailyHours') is distinct from 'array' or jsonb_array_length(item->'dailyHours')>31 then
            raise exception 'Historical daily hours must have up to 31 values.';
          end if;
          if exists (select 1 from jsonb_array_elements(item->'dailyHours') hour
            where case jsonb_typeof(hour) when 'null' then false when 'number' then
              (hour#>>'{}')::numeric not between 0 and 24 else true end) then
            raise exception 'Historical hours must be between 0 and 24 for each day.';
          end if;
        end if;

        insert into payroll_private.periods(site_id,month,actor) values(site,period,actor_id) on conflict do nothing;
        insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor)
          values(worker,site,period,'historical',payload->>'fingerprint',item || jsonb_build_object('importId',item_id),amount,actor_id)
          returning id into generated;
        insert into payroll_private.snapshots(liability_id,revision,evidence,calculation,approved_by)
          values(generated,1,jsonb_build_object('importId',item_id,'historical',true),item,actor_id);
      end if;
      selected_count := selected_count+1;
    end loop;
    perform payroll_private.audit_event(site,actor_id,'payroll_import',item_id,jsonb_build_object('rows',selected_count,'mode',input_mode));
    return jsonb_build_object('id',item_id,'rows',selected_count);
  end if;
  perform payroll_private.audit_event(site,actor_id,operation,item_id);
  return jsonb_build_object('id',item_id);
end $$;

create function public.payroll_request(site uuid, operation text, payload jsonb default '{}')
returns jsonb language sql set search_path = '' as $$
  select payroll_private.route(site,operation,payload)
$$;

revoke execute on all functions in schema payroll_private from public, anon, authenticated, service_role;
grant execute on function payroll_private.route(uuid,text,jsonb) to authenticated;
grant execute on function payroll_private.store_calculation(uuid,uuid,uuid,date,text,jsonb,boolean,integer) to service_role;
revoke all on function public.payroll_request(uuid,text,jsonb) from public, anon, service_role;
grant execute on function public.payroll_request(uuid,text,jsonb) to authenticated;
