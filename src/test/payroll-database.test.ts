// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { evaluatePayroll, type PayrollEvidence } from "@/lib/payroll/evaluate";

const db = new PGlite();
const developer = "00000000-0000-4000-8000-000000000001";
const manager = "00000000-0000-4000-8000-000000000002";
const admin = "00000000-0000-4000-8000-000000000003";
const site = "00000000-0000-4000-8000-000000000010";
const otherSite = "00000000-0000-4000-8000-000000000020";
const worker = "00000000-0000-4000-8000-000000000100";
const importedWorker = "00000000-0000-4000-8000-000000000110";
const month = "2020-11-01";
const date = "2020-11-30";

async function query<T>(sql: string, params: unknown[] = []) {
  return (await db.query<{ value: T }>(sql, params)).rows[0]?.value as T;
}

async function role(user: string, name = "authenticated") {
  await db.exec(`reset role; set role ${name}`);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
}

function request<T>(operation: string, payload: unknown = {}, targetSite = site) {
  return query<T>("select public.payroll_request($1,$2,$3) as value", [
    targetSite,
    operation,
    JSON.stringify(payload),
  ]);
}

async function store(
  approve: boolean,
  expected: number | null = null,
  inputs?: { evidence: PayrollEvidence; fingerprint: string },
  selection = { worker, site, month },
) {
  await role(developer);
  const source =
    inputs ??
    (await request<{ evidence: PayrollEvidence; fingerprint: string }>(
      "inputs",
      {
        employeeId: selection.worker,
        month: selection.month,
        approve,
      },
      selection.site,
    ));
  const calculation = evaluatePayroll(source.evidence);
  const result = JSON.stringify(calculation, (_name, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  await role("", "service_role");
  const stored = await query<{ id: string; revision: number }>(
    "select public.payroll_store($1,$2,$3,$4,$5,$6,$7,$8) as value",
    [
      selection.site,
      selection.worker,
      selection.month,
      source.fingerprint,
      result,
      approve,
      expected,
      developer,
    ],
  );
  return { ...stored, calculation };
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create table auth.users (
      id uuid primary key,email text,email_confirmed_at timestamptz,
      raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}'
    );
    grant usage on schema auth to anon,authenticated,service_role;
    create schema storage;
    create table storage.buckets (
      id text primary key,name text not null,public boolean default false,
      file_size_limit bigint,allowed_mime_types text[]
    );
    alter default privileges in schema public grant all on tables to anon,authenticated;
    create table storage.objects (
      id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner_id text,
      created_at timestamptz default now(),metadata jsonb default '{}'
    );
    alter table storage.objects enable row level security;
  `);
  const directory = "supabase/migrations";
  const migrations = readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const baseline = readFileSync(`${directory}/${migrations[0]}`, "utf8");
  await db.exec("insert into storage.buckets(id,name) values ('unexpected','unexpected')");
  await expect(db.exec(baseline)).rejects.toThrow(/requires an empty Attendance destination/);
  await db.exec("delete from storage.buckets where id = 'unexpected'");
  for (const file of migrations.filter((name) => name < "20261210182000")) {
    await db.exec(readFileSync(`${directory}/${file}`, "utf8"));
  }

  await db.exec(`
    alter table auth.users disable trigger simex_user_created;
    insert into auth.users(id,email,email_confirmed_at)
    values ('${developer}','developer@example.test',now()),('${manager}','manager@example.test',now()),('${admin}','admin@example.test',now());
    alter table auth.users enable trigger simex_user_created;
    insert into public.account_access(user_id,status,modules,site_ids)
    values ('${developer}','active','{site_office}','{}'),('${manager}','active','{site_office}','{${site}}'),('${admin}','active','{site_office}','{}');
    insert into public.user_roles(user_id,role) values ('${developer}','developer'),('${manager}','manager'),('${admin}','admin');
    insert into public.sites(id,name,code,working_days)
    values ('${site}','Payroll test site','PAY','{0,1,2,3,4,5,6}'),('${otherSite}','Other project','OTHER','{0,1,2,3,4,5,6}');
    insert into public.employees(id,employee_code,full_name,site_id,joining_date)
    values ('${worker}','T-1','Synthetic Employee','${site}','${date}'),('${importedWorker}','T-2','Synthetic Import','${site}','${date}');
    with batch as (
      insert into public.attendance_batches(client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified)
      select gen_random_uuid(),'${site}','qr',event,'${date}','${developer}',0,0,true
      from unnest(array['morning_in','morning_out','afternoon_in','final_out']) event
      returning id,event
    )
    insert into public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by)
      select id,'${worker}','${site}','${date}',event,
        ('${date} '|| case event when 'morning_in' then '07:00' when 'morning_out' then '12:00'
          when 'afternoon_in' then '14:00' else '17:50' end || '+06')::timestamptz,'${developer}' from batch;
    select set_config('request.jwt.claim.sub','${developer}',false);
    insert into public.attendance_corrections(id,employee_id,site_id,work_date,event,proposed_time,reason,requested_by)
      values ('00000000-0000-4000-8000-000000000901','${worker}','${site}','${date}','final_out','${date} 18:00+06',
        'Synthetic verified checkout correction','${developer}');
    update public.attendance_corrections set status='approved' where id='00000000-0000-4000-8000-000000000901';
    insert into public.overtime_approvals(employee_id,site_id,work_date,minutes,status,decided_by)
      values ('${worker}','${site}','${date}',20,'approved','${developer}');
  `);
}, 30_000);
afterAll(async () => {
  await db.close();
});

describe.sequential("isolated payroll database lifecycle", () => {
  it("denies anonymous, raw table access, forged server writes, and ungranted Admin access", async () => {
    await role("", "anon");
    await expect(request("list", { month })).rejects.toThrow(/permission denied/);
    await role(admin);
    await expect(request("list", { month })).rejects.toThrow(/Payroll access denied/);
    await expect(db.query("select * from payroll_private.structures")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query("select public.payroll_store(null,null,null,null,null,false,null,null)"),
    ).rejects.toThrow(/permission denied/);
    await role(developer);
    await request("grant", { userId: manager, capability: "view", enabled: true });
    await role(manager);
    expect((await request<{ workers: unknown[] }>("list", { month })).workers).toHaveLength(2);
    await expect(request("list", { month }, otherSite)).rejects.toThrow(/Payroll access denied/);
    await expect(request("adjustment", { employeeId: worker, month })).rejects.toThrow(
      /Payroll access denied/,
    );
  });

  it("imports salary structures and historical evidence atomically and prevents duplicate liabilities", async () => {
    await role(developer);
    await request("import", {
      mode: "structures",
      fingerprint: "a".repeat(64),
      reviewed: true,
      rows: [
        {
          employeeId: worker,
          code: "T-1",
          effectiveFrom: month,
          category: "worker",
          method: "hourly",
          monthlyBasic: "2400000",
          monthlyMinutes: 14400,
          salaryDays: 30,
          standardDailyMinutes: 480,
          allowances: [{ id: "Site", basis: "daily", amount: "5000" }],
        },
      ],
    });
    const history = {
      mode: "historical",
      fingerprint: "b".repeat(64),
      reviewed: true,
      month,
      rows: [
        {
          employeeId: importedWorker,
          code: "",
          matchConfirmed: true,
          gross: "200000",
          net: "180000",
          sourceLine: 7,
        },
      ],
    };
    await request("import", history);
    await expect(request("import", { ...history, fingerprint: "c".repeat(64) })).rejects.toThrow(
      /duplicate key/,
    );
    const recorded = await request<{ liabilities: { status: string }[] }>("employee", {
      employeeId: importedWorker,
      month,
    });
    expect(recorded.liabilities[0]?.status).toBe("historical");
  });

  it("calculates attendance-based earnings, posts advances once and locks approval", async () => {
    await role(developer);
    const policy = await request<{ id: string }>("policy", {
      effectiveFrom: month,
      payLeave: true,
      payHolidays: true,
      payAdditional: true,
      overtimeBasis: "attendance_policy",
      approvalRequired: true,
      bps: 20000,
    });
    const advance = "00000000-0000-4000-8000-000000000201";
    await request("advance", {
      employeeId: worker,
      id: advance,
      issuedOn: month,
      amount: "5000",
      reason: "Advance",
    });
    await request("repayment", {
      employeeId: worker,
      id: "00000000-0000-4000-8000-000000000202",
      advanceId: advance,
      month,
      amount: "2500",
    });
    await request("adjustment", {
      employeeId: worker,
      id: "00000000-0000-4000-8000-000000000203",
      month,
      amount: "1000",
      kind: "allowance",
      reason: "Site travel",
    });
    const draft = await store(false);
    expect(draft.calculation.issues).toContain("Payroll policy requires management confirmation.");
    await expect(store(true, draft.revision)).rejects.toThrow(/Resolve payroll issues/);
    await role(developer);
    await request("policy", { id: policy.id });
    await expect(store(true, draft.revision)).rejects.toThrow(/Recalculate/);
    const current = await store(false);
    expect(current.calculation.issues).toEqual([]);
    expect(current.calculation).toMatchObject({
      regular: 86667n,
      overtime: 6667n,
      allowances: 6000n,
      deductions: 2500n,
      net: 96834n,
    });
    await role(developer);
    await request("allocate", {
      employeeId: worker,
      month,
      method: "percentage",
      rows: [
        { projectId: site, weight: "5000" },
        { projectId: otherSite, weight: "5000" },
      ],
    });
    const allocated = await store(false);
    expect(allocated.calculation.allocations).toHaveLength(2);
    await store(true, allocated.revision);
    await expect(store(false)).rejects.toThrow(/locked/);
    await role(developer);
    const detail = await request<{
      advances: { balance: string; repayments: { posted_at: string }[] }[];
      liabilities: { status: string }[];
    }>("employee", { employeeId: worker, month });
    expect(detail.liabilities[0]?.status).toBe("approved");
    expect(detail.advances[0]?.balance).toBe("2500");
    expect(detail.advances[0]?.repayments[0]?.posted_at).toBeTruthy();
    expect(await request("overview", { month })).toMatchObject({
      payable: "96834",
      paid: "0",
      projectExpense: "49667",
    });
    expect(await request("overview", { month }, otherSite)).toMatchObject({
      payable: "0",
      projectExpense: "49667",
    });
    expect(await request("report", { month, employeeId: worker })).toHaveLength(1);
    expect(await request("export", { month })).toHaveLength(2);
  });

  it("consolidates a transfer month without leaking the liability to a single-site grant", async () => {
    const transferred = "00000000-0000-4000-8000-000000000215";
    await db.exec(`reset role;
      insert into public.employees(id,employee_code,full_name,site_id,joining_date)
        values ('${transferred}','TRANSFER-1','Synthetic Transfer','${otherSite}','2020-11-29');
      insert into public.employee_transfers(employee_id,from_site_id,to_site_id,moved_at)
        values ('${transferred}','${site}','${otherSite}','2020-11-30 00:00+06');
      with batch as (
        insert into public.attendance_batches(client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified)
        select gen_random_uuid(),site_id,'qr',event,work_date,'${developer}',0,0,true
        from (values ('${site}'::uuid,date '2020-11-29'),('${otherSite}'::uuid,date '2020-11-30')) work(site_id,work_date)
          cross join unnest(array['morning_in','morning_out','afternoon_in','final_out']) event
        returning id,event,site_id,work_date
      )
      insert into public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by)
      select id,'${transferred}',site_id,work_date,event,
        (work_date::text||' '||case event when 'morning_in' then '07:00' when 'morning_out' then '12:00'
          when 'afternoon_in' then '14:00' else '17:00' end||'+06')::timestamptz,'${developer}' from batch;`);
    await role(developer);
    // Keep the local revision effective at the destination and the prior revision in place at source.
    await db.exec(`reset role;
      insert into payroll_private.structures(employee_id,site_id,effective_from,category,method,monthly_basic,
        monthly_minutes,salary_days,daily_minutes,actor)
      values ('${transferred}','${site}','2020-11-01','worker','monthly',300000,14400,30,480,'${developer}');`);
    await role(developer);
    await request(
      "structure",
      {
        employeeId: transferred,
        effectiveFrom: month,
        category: "worker",
        method: "monthly",
        monthlyBasic: "600000",
        monthlyMinutes: 14400,
        salaryDays: 30,
        standardDailyMinutes: 480,
      },
      otherSite,
    );
    const policy = await request<{ id: string }>(
      "policy",
      {
        effectiveFrom: month,
        payLeave: true,
        payHolidays: true,
        payAdditional: true,
        overtimeBasis: "attendance_policy",
        approvalRequired: true,
        bps: 20000,
      },
      otherSite,
    );
    const selection = { worker: transferred, site: otherSite, month };
    const unconfirmed = await store(false, null, undefined, selection);
    expect(unconfirmed.calculation.issues).toContain(
      "Payroll policy requires management confirmation.",
    );
    await role(developer);
    await request("policy", { id: policy.id }, otherSite);
    await db.exec(`reset role;
      select set_config('request.jwt.claim.sub','${developer}',false);
      insert into public.attendance_corrections(id,employee_id,site_id,work_date,event,proposed_time,reason,requested_by)
        values ('00000000-0000-4000-8000-000000000902','${transferred}','${otherSite}','2020-11-29','final_out',
          '2020-11-29 17:00+06','Synthetic conflicting checkout','${developer}');
      update public.attendance_corrections set status='approved' where id='00000000-0000-4000-8000-000000000902';`);
    const conflict = await store(false, null, undefined, selection);
    expect(conflict.calculation.issues).toContain(
      "2020-11-29: split-site attendance needs review before approval.",
    );
    await expect(store(true, conflict.revision, undefined, selection)).rejects.toThrow(
      /Resolve payroll issues/,
    );
    await db.exec(
      "reset role; delete from public.attendance_corrections where id='00000000-0000-4000-8000-000000000902'",
    );
    const draft = await store(false, null, undefined, selection);
    expect(draft.calculation.issues).toEqual([]);
    expect(draft.calculation.net).toBe(30000n);
    expect(draft.calculation.allocations).toEqual([
      { projectId: site, amount: 10000n },
      { projectId: otherSite, amount: 20000n },
    ]);
    const replay = await store(false, null, undefined, { ...selection, site });
    expect([replay.id, replay.revision]).toEqual([draft.id, draft.revision]);
    await store(true, draft.revision, undefined, selection);
    await role(manager);
    const hidden = await request<{ liabilities: unknown[] }>("employee", {
      employeeId: transferred,
      month,
    });
    expect(hidden.liabilities).toEqual([]);
    await role(developer);
    const access = await request<{ liabilities: { id: string; site_id: string }[] }>(
      "employee",
      { employeeId: transferred, month },
      otherSite,
    );
    expect(access.liabilities[0]).toMatchObject({ id: draft.id, site_id: site });
  });

  it("preserves the previous approval when an authorized amendment is posted", async () => {
    const liability = "00000000-0000-4000-8000-000000000701";
    await db.exec(`reset role;
      insert into payroll_private.periods(site_id,month,actor) values ('${site}','2020-12-01','${developer}');
      insert into payroll_private.liabilities(id,employee_id,site_id,month,status,input_hash,calculation,net,actor)
        values ('${liability}','${importedWorker}','${site}','2020-12-01','approved','fixture',
         '{"net":"12000","gross":"12000","allowances":"0","deductions":"0"}',12000,'${developer}');
      insert into payroll_private.snapshots(liability_id,revision,evidence,calculation,approved_by)
        select id,revision,'{}',calculation,'${developer}' from payroll_private.liabilities where id='${liability}';`);
    await role(developer);
    await request("amend", {
      liabilityId: liability,
      revision: 1,
      id: "00000000-0000-4000-8000-000000000702",
      kind: "deduction",
      amount: "1000",
      reason: "Authorized synthetic amendment",
    });
    await db.exec("reset role");
    const revisions = await query<string[]>(
      "select array_agg(calculation->>'net' order by revision) as value from payroll_private.snapshots where liability_id=$1",
      [liability],
    );
    expect(revisions).toEqual(["12000", "11000"]);
  });

  it("handles partial payment, retries, balance checks, reversal and revocation", async () => {
    await role(developer);
    const detail = await request<{ liabilities: { id: string }[] }>("employee", {
      employeeId: worker,
      month,
    });
    const liabilityId = detail.liabilities[0]!.id;
    const payment = "00000000-0000-4000-8000-000000000301";
    const payload = {
      liabilityId,
      id: payment,
      amount: "40000",
      paidOn: date,
      method: "cash",
      reference: "receipt-1",
    };
    await request("payment", payload);
    expect(await request("payment", payload)).toMatchObject({ duplicate: true });
    await expect(
      request("payment", {
        ...payload,
        id: "00000000-0000-4000-8000-000000000302",
        amount: "70000",
      }),
    ).rejects.toThrow(/outstanding balance/);
    await request("reverse_payment", {
      liabilityId,
      id: "00000000-0000-4000-8000-000000000303",
      paymentId: payment,
      notes: "Corrected payment record",
    });
    const after = await request<{ liabilities: { paid: string; status: string }[] }>("employee", {
      employeeId: worker,
      month,
    });
    expect(after.liabilities[0]).toMatchObject({ paid: "0", status: "approved" });
    await request("payment", {
      ...payload,
      id: "00000000-0000-4000-8000-000000000304",
      amount: "96834",
      reference: "paid-in-full",
    });
    expect(await request("overview", { month })).toMatchObject({
      paid: "96834",
      outstanding: "30000",
    });

    await request("grant", { userId: manager, capability: "view", enabled: false });
    await role(manager);
    await expect(request("employee", { employeeId: worker, month })).rejects.toThrow(
      /Payroll access denied/,
    );
  });

  it("amends a weighted allocation without overwriting approval snapshots or payments", async () => {
    await role(developer);
    const current = (
      await request<{ liabilities: { id: string; revision: number }[] }>("employee", {
        employeeId: worker,
        month,
      })
    ).liabilities[0]!;
    const previousProjects = await request<{ amount: string }[]>("report", {
      month,
      kind: "projects",
      employeeId: worker,
    });
    expect(previousProjects[0]?.amount).toBe("49667");
    await request("amend", {
      liabilityId: current.id,
      revision: current.revision,
      id: "00000000-0000-4000-8000-000000000305",
      kind: "allowance",
      amount: "1",
      reason: "Synthetic rounding amendment",
    });
    const latest = (
      await request<{
        liabilities: {
          net: string;
          paid: string;
          revision: number;
          calculation: { allocations: { amount: string }[] };
        }[];
      }>("employee", { employeeId: worker, month })
    ).liabilities[0]!;
    expect(latest).toMatchObject({ net: "96835", paid: "96834", revision: current.revision + 1 });
    expect(latest.calculation.allocations.map((item) => item.amount)).toEqual(["49668", "49667"]);
    await db.exec("reset role");
    expect(
      await query<string[]>(
        "select array_agg(calculation->>'net' order by revision) as value from payroll_private.snapshots where liability_id=$1",
        [current.id],
      ),
    ).toEqual(["96834", "96835"]);
    await role(developer);
    for (const kind of [
      "hours",
      "overtime",
      "advances",
      "allowances",
      "deductions",
      "payments",
      "projects",
      "history",
    ]) {
      expect(
        (await request<unknown[]>("export", { month, kind, employeeId: worker })).length,
      ).toBeGreaterThan(0);
    }
  });

  it("pages through every eligible employee in the selected bulk filters", async () => {
    await db.exec(`reset role;
      insert into public.employees(employee_code,full_name,site_id,joining_date)
        select 'BULK-'||n,'Synthetic Bulk '||n,'${site}','2020-11-25' from generate_series(1,175) n;
      insert into public.employees(employee_code,full_name,site_id,joining_date)
        values ('BULK-OTHER','Synthetic Bulk other site','${otherSite}','2020-11-25');`);
    await role(developer);
    const first = await request<{ id: string }[]>("bulk_roster", { month, search: "BULK-" });
    const last = await request<{ id: string }[]>("bulk_roster", {
      month,
      search: "BULK-",
      after: first[99]?.id,
    });
    expect(first).toHaveLength(100);
    expect(last).toHaveLength(75);
    expect(new Set([...first, ...last].map((item) => item.id)).size).toBe(175);
  });
});

it("installs private photo storage and leaves initial Developer enrollment unarmed", async () => {
  await role("");
  await db.exec("reset role");
  const {
    rows: [setup],
  } = await db.query<{
    bootstrap_count: number;
    public: boolean;
    allowed_mime_types: string[];
    anonymous_employee_read: boolean;
    manager_attendance_write: boolean;
    authenticated_profile_insert: boolean;
  }>(`
    select (select count(*)::int from public.system_bootstrap) as bootstrap_count,
      b.public, b.allowed_mime_types,
      has_table_privilege('anon', 'public.employees', 'SELECT') as anonymous_employee_read,
      has_table_privilege('authenticated', 'public.attendance_records', 'INSERT') as manager_attendance_write,
      has_table_privilege('authenticated', 'public.profiles', 'INSERT') as authenticated_profile_insert
    from storage.buckets b where id='attendance-photos'
  `);
  expect(setup).toEqual({
    bootstrap_count: 0,
    public: false,
    allowed_mime_types: ["image/webp", "image/jpeg"],
    anonymous_employee_read: false,
    manager_attendance_write: false,
    authenticated_profile_insert: false,
  });
});

it("retires obsolete payroll writes without altering saved approvals or payments", async () => {
  await db.exec("reset role");
  const snapshotSql = `select jsonb_build_object(
    'snapshots',(select jsonb_agg(to_jsonb(s) order by s.liability_id,s.revision) from payroll_private.snapshots s),
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from payroll_private.payments p),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.liability_id,a.project_id) from payroll_private.allocations a)
  ) as value`;
  const before = await query(snapshotSql);
  await db.exec(
    readFileSync("supabase/migrations/20261210182000_manual_attendance_payroll_finish.sql", "utf8"),
  );
  expect(await query(snapshotSql)).toEqual(before);
  await role(developer);
  for (const operation of ["allocate", "reverse_payment", "amend"]) {
    await expect(request(operation)).rejects.toThrow(/retired/);
  }
  expect(
    await request<unknown[]>("export", { month, kind: "payments", employeeId: worker }),
  ).not.toHaveLength(0);
});

it("scopes Head Office data and reuses attendance, transfers and the payroll calculator", async () => {
  await db.exec("reset role");
  await db.exec(readFileSync("supabase/migrations/20261210190000_head_office.sql", "utf8"));
  const office = await query<string>(
    "select id as value from public.sites where department='head_office'",
  );
  const workerId = "00000000-0000-4000-8000-000000000666";
  const workingDay = "2021-05-03";
  const scopeMonth = "2021-05-01";
  await role(developer);
  expect(await query("select public.can_access_site($1) as value", [office])).toBe(true);
  await role(admin);
  expect(await query("select public.can_access_site($1) as value", [office])).toBe(false);
  expect(await query("select public.can_access_site($1) as value", [site])).toBe(true);
  await role(manager);
  expect(await query("select public.can_access_site($1) as value", [office])).toBe(false);
  await expect(
    query("select public.head_office_attendance($1,$2,'roster') as value", [office, workingDay]),
  ).rejects.toThrow(/Head Office access required/);

  await role(developer);
  await query("select public.manage_account($1,'active','manager',array['head_office']) as value", [
    manager,
  ]);
  await query("select public.save_head_office_schedule($1,$2,$3) as value", [
    office,
    scopeMonth,
    JSON.stringify({
      start: 540,
      end: 1020,
      breakMinutes: 60,
      graceMinutes: 5,
      days: [1, 2, 3, 4, 5],
      overtimeAfter: 1050,
      overtimeBasis: "threshold",
    }),
  ]);
  await db.exec("reset role");
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id,joining_date) values($1,'HO-T1','Synthetic Office Employee',$2,$3)",
    [workerId, office, workingDay],
  );
  await role(manager);
  expect(await query("select public.can_access_site($1) as value", [site])).toBe(false);
  expect(await query("select count(*)::int as value from public.sites where id=$1", [site])).toBe(
    0,
  );
  expect(
    await query("select public.photo_site_allowed($1) as value", [`${office}/synthetic.jpg`]),
  ).toBe(false);
  await expect(request("list", { month: scopeMonth }, office)).rejects.toThrow(
    /Payroll access denied/,
  );
  const call = (day: string, action: string, rows: unknown[] = []) =>
    query("select public.head_office_attendance($1,$2,$3,$4) as value", [
      office,
      day,
      action,
      JSON.stringify(rows),
    ]);
  const attendance = {
    employeeId: workerId,
    status: "present",
    checkIn: 550,
    checkout: 1110,
    breakMinutes: 60,
    remarks: "Reviewed paper register",
    source: "excel",
  };
  expect(await call(workingDay, "save", [attendance])).toEqual({ changed: 1 });
  await expect(call(workingDay, "save", [attendance])).rejects.toThrow(/Attendance changed/);
  await expect(call(workingDay, "save", [attendance, attendance])).rejects.toThrow(/appear once/);
  const report = await query<
    {
      regular: number;
      additional: number;
      overtime: number;
      source: string;
      office: { lateMinutes: number; updatedAt: string };
    }[]
  >("select public.head_office_report($1,$2,$2) as value", [office, workingDay]);
  expect(report[0]).toMatchObject({
    regular: 410,
    additional: 30,
    overtime: 60,
    source: "head_office_excel",
    office: { lateMinutes: 5 },
  });
  const today = await query<string>(
    "select ((now() at time zone 'Asia/Dhaka')::date)::text as value",
  );
  expect(await call(today, "save", [{ employeeId: workerId, status: "absent" }])).toEqual({
    changed: 1,
  });
  await expect(
    call(workingDay, "delete", [{ ...attendance, expectedAt: report[0]?.office.updatedAt }]),
  ).rejects.toThrow(/Admin or Developer/);
  await expect(
    query("select public.historical_attendance_request($1,$2,'manual_roster') as value", [
      office,
      scopeMonth,
    ]),
  ).rejects.toThrow(/attendance workflow for this department/);

  await role(developer);
  await request(
    "structure",
    {
      employeeId: workerId,
      effectiveFrom: scopeMonth,
      category: "worker",
      method: "hourly",
      monthlyBasic: "2400000",
      monthlyMinutes: 14400,
      salaryDays: 30,
      standardDailyMinutes: 480,
      allowances: [],
    },
    office,
  );
  const policy = await request<{ id: string }>(
    "policy",
    {
      effectiveFrom: scopeMonth,
      payLeave: false,
      payHolidays: false,
      payAdditional: false,
      approvalRequired: false,
      overtimeBasis: "attendance_policy",
      fixed: "10000",
    },
    office,
  );
  await request("policy", { id: policy.id }, office);
  const result = await request<{ evidence: PayrollEvidence }>(
    "inputs",
    { employeeId: workerId, month: scopeMonth },
    office,
  );
  const dayResult = evaluatePayroll(result.evidence).days.find((day) => day.date === workingDay);
  expect(dayResult).toMatchObject({
    regularMinutes: 410,
    payableOvertimeMinutes: 60,
    attendanceSource: "head_office_excel",
  });

  await query(
    "select public.manage_account($1,'active','manager',array['site_office','head_office'],array[$2]::uuid[]) as value",
    [manager, site],
  );
  await role(manager);
  expect(
    await query("select public.can_access_site($1) and public.can_access_site($2) as value", [
      office,
      site,
    ]),
  ).toBe(true);
  await role(developer);
  await db.query("update public.sites set latitude=23.8,longitude=90.4 where id=$1", [site]);
  const submit = (location: string) =>
    query(
      "select public.submit_attendance(gen_random_uuid(),$1,null,'qr','morning_in',array[$2]::uuid[],null,null,null,'{}'::text[],0) as value",
      [location, workerId],
    );
  await expect(submit(site)).rejects.toThrow(/location reading is required/i);
  await expect(submit(office)).rejects.toThrow(/no valid location boundary/);
  const savedDraft = await store(false, null, undefined, {
    worker: workerId,
    site: office,
    month: scopeMonth,
  });
  await store(true, savedDraft.revision, undefined, {
    worker: workerId,
    site: office,
    month: scopeMonth,
  });
  await role(developer);
  await expect(
    call(workingDay, "delete", [{ ...attendance, expectedAt: report[0]?.office.updatedAt }]),
  ).rejects.toThrow(/Finalized payroll protects/);
  await db.query("update public.employees set site_id=$1 where id=$2", [site, workerId]);
  const past = await query("select day_site as value from payroll_private.day_sites($1,$2,$2)", [
    workerId,
    workingDay,
  ]).catch(async () => {
    await db.exec("reset role");
    return query("select day_site as value from payroll_private.day_sites($1,$2,$2)", [
      workerId,
      workingDay,
    ]);
  });
  expect(past).toBe(office);
  expect(
    await query("select day_site as value from payroll_private.day_sites($1,$2,$2)", [
      workerId,
      today,
    ]),
  ).toBe(office);
  expect(
    await query(
      "select count(*)::int as value from public.audit_logs where action='head_office_attendance_save' and subject_id=$1",
      [workerId],
    ),
  ).toBe(2);
}, 30_000);

it("protects confidential employee payment information independently of the employee roster", async () => {
  await db.exec("reset role");
  const before = await query("select count(*)::int as value from public.employees");
  await db.exec(
    readFileSync("supabase/migrations/20261212093000_employee_information.sql", "utf8"),
  );
  expect(await query("select count(*)::int as value from public.employees")).toBe(before);
  await role(developer);
  const office = await query<string>(
    "select id as value from public.sites where department='head_office'",
  );
  const workerId = await query<string>(
    "select id as value from public.employees where employee_code='HO-T1'",
  );
  const currentSite = await query<string>(
    "select site_id as value from public.employees where id=$1",
    [workerId],
  );
  const call = (action: string, subject = workerId, payload: object = {}, location = currentSite) =>
    query("select public.employee_payment_request($1,$2,$3,$4) as value", [
      location,
      action,
      subject,
      JSON.stringify(payload),
    ]);
  await expect(call("reveal")).rejects.toThrow(/Employee payment access required/);
  await call("grant", developer);
  const details = {
    method: "bank",
    bank_name: "Example Bank",
    bank_number: "0012345678",
    routing: "012345678",
  };
  await call("save", workerId, details);
  expect(await call("masked")).toMatchObject({ bank_number: "•••• 5678", routing: "•••• 5678" });
  expect(await call("reveal")).toEqual(details);
  expect(await call("export")).toEqual(details);
  await db.query("update public.employees set profile_details=$2 where id=$1", [
    workerId,
    JSON.stringify({ email: "worker@example.test", emergency_mobile: "01700000000" }),
  ]);
  await expect(
    db.query("update public.employees set profile_details=$2 where id=$1", [
      workerId,
      JSON.stringify({ bank_number: "0012345678" }),
    ]),
  ).rejects.toThrow(/employee_profile_details_valid/);

  await role(manager);
  await expect(call("reveal")).rejects.toThrow(/Employee payment access required/);
  await expect(call("grant", manager)).rejects.toThrow(/Developer access required/);
  await expect(
    query("select details as value from payroll_private.employee_payment_details"),
  ).rejects.toThrow(/permission denied/);
  expect(
    await query("select profile_details->>'email' as value from public.employees where id=$1", [
      workerId,
    ]),
  ).toBe("worker@example.test");

  await role(developer);
  await call("grant", manager);
  await role(manager);
  expect(await call("reveal")).toEqual(details);
  await expect(call("export")).rejects.toThrow(/Payroll export permission required/);
  await expect(call("save", workerId, details, office)).rejects.toThrow(
    /Employee payment access required/,
  );
  const importRecord = {
    employee_code: "PAY-TEST",
    full_name: "Synthetic payment details",
    department: "",
    designation: "",
    employment_type: "daily",
    mobile_number: "",
  };
  const importBatch = (rows: object[]) =>
    query("select public.import_employees_with_payment($1,$2) as value", [
      currentSite,
      JSON.stringify(rows),
    ]);
  await expect(
    importBatch([{ ...importRecord, payment: { bank_number: 123 } }, importRecord]),
  ).rejects.toThrow(/must be text/);
  expect(
    await query(
      "select count(*)::int as value from public.employees where employee_code='PAY-TEST'",
    ),
  ).toBe(0);
  expect(
    await importBatch([
      { ...importRecord, payment: { method: "bkash", bkash_number: "01700000000" } },
    ]),
  ).toEqual([{ employee_code: "PAY-TEST" }]);
  expect(await importBatch([{ ...importRecord, payment: { method: "cash" } }])).toEqual([]);

  await role(developer);
  await call("revoke", manager);
  expect(
    await query(
      "select count(*)::int as value from public.audit_logs where action like 'employee_payment%' and details::text like '%0012345678%'",
    ),
  ).toBe(0);
  await role(manager);
  await expect(call("reveal")).rejects.toThrow(/Employee payment access required/);
}, 30_000);

it("enforces Developer, Admin and Manager permissions independently at new and existing locations", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261212100000_permission_consistency.sql", "utf8"),
  );
  const office = await query<string>(
    "select id as value from public.sites where department='head_office'",
  );
  const siteAccess = (location: string) =>
    query("select public.can_access_site($1) as value", [location]);
  const paymentAccess = (location: string) =>
    query("select public.employee_payment_request($1,'access') as value", [location]);
  const grants = (
    location: string,
    target: string,
    caps: string[] | null = null,
    payment: boolean | null = null,
  ) =>
    query("select public.manage_work_location_permissions($1,$2,$3,$4) as value", [
      location,
      target,
      caps,
      payment,
    ]);

  // Exercise RLS for a new location with an empty roster and no feature grants.
  await role(developer);
  const created = await query<string>(
    "insert into public.sites(code,name,latitude,longitude) values('AUTH-T1','New permission test site',23.8,90.4) returning id as value",
  );
  expect(
    await query("select count(*)::int as value from public.employees where site_id=$1", [created]),
  ).toBe(0);
  expect(await paymentAccess(created)).toMatchObject({ allowed: true, export: true });
  expect(await paymentAccess(office)).toMatchObject({ allowed: true, export: true });
  expect(await request("access", {}, created)).toMatchObject({
    developer: true,
    capabilities: expect.arrayContaining(["view", "import", "export", "approve"]),
  });
  await expect(grants(created, developer, ["view"], true)).rejects.toThrow(
    /Developer access is automatic/,
  );
  await expect(
    query(
      "select public.submit_attendance(gen_random_uuid(),$1,null,'qr','morning_in',array[$2]::uuid[],null,null,null,'{}',0) as value",
      [created, worker],
    ),
  ).rejects.toThrow(/location reading is required/i);
  await query("select public.manage_account($1,'active','admin',array['head_office']) as value", [
    admin,
  ]);
  await query(
    "select public.manage_account($1,'active','manager',array['head_office','site_office'],array[$2]::uuid[]) as value",
    [manager, site],
  );

  await role(admin);
  expect(await siteAccess(office)).toBe(true);
  expect(await siteAccess(created)).toBe(false);
  expect(await query("select public.can_manage_construction_sites() as value")).toBe(false);
  expect(await paymentAccess(office)).toMatchObject({ allowed: false, export: false });
  expect(await request("access", {}, office)).toMatchObject({ capabilities: [] });
  await expect(grants(office, admin, ["view"], true)).rejects.toThrow(/Developer access/);
  await expect(paymentAccess(created)).rejects.toThrow(/Work location access/);

  await role(manager);
  expect(await siteAccess(site)).toBe(true);
  expect(await siteAccess(office)).toBe(true);
  expect(await siteAccess(created)).toBe(false);
  await expect(
    query(
      "insert into public.sites(code,name) values('AUTH-NO','Denied site') returning id as value",
    ),
  ).rejects.toThrow(/row-level security/);
  await expect(grants(site, manager, ["view"], true)).rejects.toThrow(/Developer access/);

  await role(developer);
  await expect(grants(created, manager, ["view"], true)).rejects.toThrow(
    /department and work location/,
  );
  await expect(grants(office, admin, ["export"], null)).rejects.toThrow(/require View payroll/);
  expect(await grants(office, admin, ["view", "export"], null)).toMatchObject({ payment: false });
  expect(await grants(site, manager, null, true)).toMatchObject({ payroll: [], payment: true });

  await role(admin);
  expect(await request("access", {}, office)).toMatchObject({ capabilities: ["view", "export"] });
  expect(await paymentAccess(office)).toMatchObject({ allowed: false, export: false });
  await role(manager);
  expect(await paymentAccess(site)).toMatchObject({ allowed: true, export: false });
  expect(await request("access", {}, site)).toMatchObject({ capabilities: [] });
  expect(await paymentAccess(office)).toMatchObject({ allowed: false, export: false });
  await role(developer);
  await grants(site, manager, ["view", "export"], null);
  await role(manager);
  expect(await paymentAccess(site)).toMatchObject({ allowed: true, export: true });
  await role(developer);
  await query("select public.manage_account($1,'active','manager',array['head_office']) as value", [
    manager,
  ]);
  await role(manager);
  await expect(paymentAccess(site)).rejects.toThrow(/Work location access/);
  expect(await request("access", {}, site)).toMatchObject({ capabilities: [] });
  await expect(
    query("select details as value from payroll_private.employee_payment_details"),
  ).rejects.toThrow(/permission denied/);
  await role(developer);
  expect(await grants(site, manager, [], false)).toMatchObject({
    workLocationAccess: false,
    payroll: [],
    payment: false,
  });

  await db.exec("reset role");
  expect(
    await query("select public.has_department($1,'future_department') as value", [developer]),
  ).toBe(true);
  expect(
    await query("select public.has_department($1,'future_department') as value", [admin]),
  ).toBe(false);
  expect(
    await query(
      "select exists(select from payroll_private.employee_payment_access where user_id=$1 and site_id=$2) as value",
      [developer, created],
    ),
  ).toBe(false);
  await db.query("update public.account_access set status='suspended' where user_id=$1", [
    developer,
  ]);
  await role(developer);
  expect(await siteAccess(office)).toBe(false);
  await expect(paymentAccess(office)).rejects.toThrow(/Work location access/);
  await db.exec("reset role");
  await db.query("update public.account_access set status='active' where user_id=$1", [developer]);
}, 30_000);

it("blocks cross-department exception decisions, GPS bypass and edits to finalized attendance", async () => {
  await db.exec("reset role");
  const pending = await query<string>(
    `insert into public.attendance_batches
      (client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified,exception_status)
    values(gen_random_uuid(),$1,'qr','morning_in','2025-02-01',$2,23,90,false,'pending') returning id as value`,
    [site, manager],
  );
  await role(admin);
  await expect(
    query("select public.review_exception($1,false) as value", [pending]),
  ).rejects.toThrow(/Site Office admin access/);
  await role(developer);
  await expect(
    query("select public.review_exception($1,true) as value", [pending]),
  ).rejects.toThrow(/requires verified GPS/);
  await query("select public.review_exception($1,false) as value", [pending]);

  await db.exec("reset role");
  const locked = await query<{ site: string; worker: string; date: string }>(`
    select jsonb_build_object('site',l.site_id,'worker',l.employee_id,'date',l.month) as value
    from payroll_private.liabilities l join public.employees e on e.id=l.employee_id and e.site_id=l.site_id
    join public.sites s on s.id=l.site_id and s.department='site_office'
    where l.status in ('approved','paid','partially_paid') order by l.month limit 1`);
  expect(locked).toBeDefined();
  await role(developer);
  await query(
    "select public.manage_account($1,'active','manager',array['site_office'],array[$2]::uuid[]) as value",
    [manager, locked.site],
  );
  await role(manager);
  const correction = await query<string>(
    `insert into public.attendance_corrections
    (employee_id,site_id,work_date,event,remove,reason,requested_by)
    values($1,$2,$3,'morning_in',true,'Synthetic correction',$4) returning id as value`,
    [locked.worker, locked.site, locked.date, manager],
  );
  await role(developer);
  await expect(
    db.query("update public.attendance_corrections set status='approved' where id=$1", [
      correction,
    ]),
  ).rejects.toThrow(/Finalized payroll protects/);
  await expect(
    db.query(
      `insert into public.overtime_approvals (employee_id,site_id,work_date,minutes,status,decided_by)
    values($1,$2,$3,30,'approved',$4)`,
      [locked.worker, locked.site, locked.date, developer],
    ),
  ).rejects.toThrow(/Finalized payroll protects/);
  await db.query("update public.attendance_corrections set status='rejected' where id=$1", [
    correction,
  ]);
}, 30_000);

it("imports completed workdays this month without opening today's live attendance", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261212170000_current_month_attendance_import.sql", "utf8"),
  );
  const period = await query<{
    today: string;
    tomorrow: string;
    recent: string;
    recentMonth: string;
    current: string;
    prior: string;
    future: string;
  }>(`
    select jsonb_build_object('today',d,'tomorrow',d+1,'recent',d-1,
      'recentMonth',date_trunc('month',d-1)::date,'current',date_trunc('month',d)::date,
      'prior',(date_trunc('month',d)-interval '1 month')::date,
      'future',(date_trunc('month',d)+interval '1 month')::date) as value
    from (select (now() at time zone 'Asia/Dhaka')::date d) days`);
  const a = "00000000-0000-4000-8000-000000000733";
  const b = "00000000-0000-4000-8000-000000000734";
  const late = "00000000-0000-4000-8000-000000000735";
  const moved = "00000000-0000-4000-8000-000000000736";
  await db.query(
    `insert into public.employees(id,employee_code,full_name,site_id,joining_date)
     values ($1,'CUR-A','Current A',$5,$7),($2,'CUR-B','Current B',$5,$7),
       ($3,'CUR-L','Just Joined',$5,$8),($4,'CUR-M','Transferred',$6,$7)`,
    [a, b, late, moved, site, otherSite, period.prior, period.today],
  );
  await db.query(
    "insert into public.employee_transfers(employee_id,from_site_id,to_site_id,moved_at) values($1,$2,$3,($4::date+time '12:00') at time zone 'Asia/Dhaka')",
    [moved, site, otherSite, period.today],
  );
  const row = (employeeId: string, date: string, overtimeMinutes = 0) => ({
    employeeId,
    date,
    regularMinutes: 480,
    additionalMinutes: 15,
    overtimeMinutes,
    status: "present",
    remarks: "Synthetic workbook",
  });
  const call = <T>(
    action: string,
    selected: string,
    rows: ReturnType<typeof row>[] = [],
    location = site,
  ) =>
    query<T>("select public.historical_attendance_request($1,$2,$3,$4) as value", [
      location,
      selected,
      action,
      JSON.stringify(rows),
    ]);

  await role(manager);
  await expect(call("roster", period.current)).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await query("select public.manage_account($1,'active','admin',array['site_office']) as value", [
    admin,
  ]);
  await query(
    "select public.manage_account($1,'active','manager',array['site_office'],array[$2]::uuid[]) as value",
    [manager, site],
  );
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','import'],null) as value",
    [site, admin],
  );
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','import'],null) as value",
    [site, manager],
  );
  await expect(call("roster", period.future)).rejects.toThrow(/current month or an earlier month/);
  const closed = /completed dates before today in Bangladesh/;
  expect(
    await call("check", period.current, [row(a, period.today), row(b, period.tomorrow)]),
  ).toEqual([expect.stringMatching(closed), expect.stringMatching(closed)]);
  await expect(call("save", period.current, [row(a, period.today)])).rejects.toThrow(closed);

  await role(admin);
  expect(
    await call("check", period.recentMonth, [row(late, period.recent), row(moved, period.recent)]),
  ).toEqual([expect.stringMatching(/not joined/), null]);
  await role(manager);
  await expect(call("roster", period.current, [], otherSite)).rejects.toThrow(
    /Payroll access denied/,
  );
  const recent = [row(a, period.recent, 35), row(b, period.recent), row(moved, period.recent)];
  expect(await call("check", period.recentMonth, recent)).toEqual([null, null, null]);
  expect(await call("save", period.recentMonth, recent)).toMatchObject({ saved: 3 });
  expect(await call("check", period.recentMonth, [recent[0]!])).toEqual([
    expect.stringMatching(/Historical attendance already exists/),
  ]);
  expect(await call("check", period.recentMonth, recent.concat(recent[0]!))).toEqual([
    expect.stringMatching(/more than once/),
    expect.stringMatching(/already exists/),
    expect.stringMatching(/already exists/),
    expect.stringMatching(/more than once/),
  ]);
  expect(await call("save", period.prior, [row(a, period.prior)])).toMatchObject({ saved: 1 });
  await db.exec("reset role");
  const blocked = await query<{ site: string; employee: string; day: string; month: string }>(`
    select jsonb_build_object('site',l.site_id,'employee',l.employee_id,'day',d.day::date,'month',l.month) as value
    from payroll_private.liabilities l
    join public.sites s on s.id=l.site_id and s.department='site_office'
    cross join lateral payroll_private.day_sites(l.employee_id,l.month,(l.month+interval '1 month - 1 day')::date) d
    where l.status in ('approved','paid','partially_paid') and d.day_site=l.site_id and not d.collision
    and exists(select from public.employees e where e.id=l.employee_id and (e.joining_date is null or e.joining_date<=d.day))
    and not payroll_private.history_live_conflict(l.employee_id,d.day::date)
    and not exists (select from payroll_private.historical_attendance h where h.employee_id=l.employee_id and h.work_date=d.day::date)
    order by l.month,d.day limit 1`);
  expect(blocked).toBeDefined();
  const shifted = await query<string>("select ($1::date+1)::text as value", [period.prior]);
  const batch = await query<string>(
    `
    insert into public.attendance_batches(client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified)
    values (gen_random_uuid(),$1,'qr','morning_in',$2,$3,23,90,true) returning id as value`,
    [site, period.prior, developer],
  );
  await db.query(
    `
    insert into public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status)
    values ($1,$2,$3,$4,'morning_in',$4::date::timestamptz,$5,'confirmed')`,
    [batch, b, site, period.prior, developer],
  );
  await role(developer);
  const correction = await query<string>(
    `
    insert into public.attendance_corrections(employee_id,site_id,work_date,event,remove,reason,requested_by)
    values($1,$2,$3,'morning_out',true,'Synthetic correction',$4) returning id as value`,
    [b, site, shifted, developer],
  );
  await db.query("update public.attendance_corrections set status='approved' where id=$1", [
    correction,
  ]);
  expect(await call("check", period.prior, [row(b, period.prior), row(b, shifted)])).toEqual([
    expect.stringMatching(/Live attendance or a correction/),
    expect.stringMatching(/Live attendance or a correction/),
  ]);
  await expect(
    call("save", blocked.month, [row(blocked.employee, blocked.day)], blocked.site),
  ).rejects.toThrow(/already approved or paid/);
  expect(await call("check", period.prior, [{ ...row(a, shifted), regularMinutes: 1500 }])).toEqual(
    [expect.stringMatching(/Check the hours and attendance status/)],
  );
  await role(manager);
  const reviewed = await query<unknown[]>(
    "select public.reviewed_attendance_days($1,$2,$2,$3) as value",
    [site, period.recent, a],
  );
  expect(reviewed).toEqual([
    expect.objectContaining({
      date: period.recent,
      employeeId: a,
      source: "excel",
      regularMinutes: 480,
      additionalMinutes: 15,
      overtimeMinutes: 35,
      remarks: "Synthetic workbook",
    }),
  ]);
  const report = await query<unknown[]>(
    "select public.reviewed_attendance_days($1,$2,$2) as value",
    [site, period.recent],
  );
  expect(report).toHaveLength(3);

  await role(developer);
  await request("structure", {
    employeeId: a,
    effectiveFrom: period.recentMonth,
    category: "worker",
    method: "hourly",
    monthlyBasic: "2400000",
    monthlyMinutes: 12000,
    salaryDays: 25,
    standardDailyMinutes: 480,
  });
  const policy = await request<{ id: string }>("policy", {
    effectiveFrom: period.recentMonth,
    payLeave: false,
    payHolidays: false,
    payAdditional: true,
    approvalRequired: true,
    overtimeBasis: "attendance_policy",
    bps: 20000,
  });
  await request("policy", { id: policy.id });
  const inputs = await request<{ evidence: PayrollEvidence; fingerprint: string }>("inputs", {
    employeeId: a,
    month: period.recentMonth,
  });
  expect(inputs.evidence.days.find((day) => day.date === period.recent)?.historical).toMatchObject({
    regularMinutes: 480,
    overtimeReviewed: false,
  });
  const draft = await store(false, null, inputs, { worker: a, site, month: period.recentMonth });
  // This fixture intentionally runs before salary eligibility is installed.
  if (period.recent >= "2026-12-26") {
    expect(draft.calculation.days.find((day) => day.date === period.recent)).toBeUndefined();
    expect(
      draft.calculation.issues.some((issue) => issue.toLowerCase().includes("eligibility")),
    ).toBe(true);
  } else {
    expect(draft.calculation.days.find((day) => day.date === period.recent)).toMatchObject({
      attendanceSource: "historical",
      actualMinutes: 530,
      regularMinutes: 480,
      payableOvertimeMinutes: 0,
    });
    expect(draft.calculation.issues).toContain(`${period.recent}: overtime approval is pending.`);
  }
  await db.exec("reset role");
  const preserved = await query<unknown>(
    `select jsonb_build_object('source',source,'reviewedBy',reviewed_by,'overtimeReviewed',overtime_reviewed,
      'punches',punches,'liveRows',(select count(*) from public.attendance_records where employee_id=$1)) as value
     from payroll_private.historical_attendance where employee_id=$1 and work_date=$2`,
    [a, period.recent],
  );
  expect(preserved).toEqual({
    source: "excel",
    reviewedBy: manager,
    overtimeReviewed: false,
    punches: null,
    liveRows: 0,
  });
});

it("exports payroll snapshots only with independent report and export access", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261213113000_monthly_salary_workbook.sql", "utf8"),
  );
  const read = (location = site, after: string | null = null) =>
    query<
      { id: string; employee_code: string; status: string; calculation: Record<string, unknown> }[]
    >("select public.monthly_salary_workbook($1,$2,$3) as value", [location, month, after]);
  await role(manager);
  await expect(read()).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await query(
    "select public.manage_account($1,'active','manager',array['site_office'],array[$2]::uuid[]) as value",
    [manager, site],
  );
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','reports'],null) as value",
    [site, manager],
  );
  await role(manager);
  await expect(read()).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','reports','export'],null) as value",
    [site, manager],
  );
  const records = await read();
  expect(records.length).toBeGreaterThan(0);
  expect(records.every((record) => !("sourceSheet" in record.calculation))).toBe(true);
  expect(await read(site, records.at(-1)!.id)).toEqual([]);
  await role(manager);
  const scoped = await read();
  expect(scoped.length).toBeGreaterThan(0);
  expect(scoped.length).toBeLessThan(records.length);
  expect(records).toEqual(expect.arrayContaining(scoped));
  await expect(read(otherSite)).rejects.toThrow(/Payroll access denied/);
  await role("", "anon");
  await expect(read()).rejects.toThrow(/permission denied/);
});

it("keeps partial salary rows independent, idempotent and protected by the existing permissions", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync(
      "supabase/migrations/20261213130000_payroll_register_and_partial_import.sql",
      "utf8",
    ),
  );
  const partial = (rows: unknown[], mode = "historical", target = "2020-10-01") =>
    query<{ index: number; status: string; reason?: string }[]>(
      "select public.payroll_import_reviewed_rows($1,$2) as value",
      [
        site,
        JSON.stringify({ mode, month: target, fingerprint: "c".repeat(64), reviewed: true, rows }),
      ],
    );
  const valid = {
    employeeId: worker,
    code: "T-1",
    gross: "120001",
    net: "100000",
    dailyEarnings: ["0", null],
  };
  const bad = { employeeId: importedWorker, code: "T-2", gross: "100", net: "200" };
  await role("", "anon");
  await expect(partial([valid])).rejects.toThrow(/permission denied/);
  await role(manager);
  await expect(partial([valid])).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await expect(partial([valid], "historical", "2099-01-01")).rejects.toThrow(/closed month/);
  expect(await partial([bad, valid])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        index: 0,
        status: "failed",
        reason: expect.stringMatching(/cannot exceed gross/),
      }),
      expect.objectContaining({ index: 1, status: "saved" }),
    ]),
  );
  expect(await partial([valid])).toEqual([
    expect.objectContaining({ index: 0, status: "already_saved" }),
  ]);
  expect(await partial([{ ...valid, net: "1" }])).toEqual([
    expect.objectContaining({ status: "failed" }),
  ]);
  expect(await partial([{ ...bad, net: "99" }])).toEqual([
    expect.objectContaining({ status: "saved" }),
  ]);
  expect(await partial([valid], "historical", month)).toEqual([
    expect.objectContaining({ status: "failed" }),
  ]);
  const summary = (location = site, totals = false) =>
    query<{ gross: string; net: string; workers: { figures: unknown; structure: unknown }[] }>(
      "select public.payroll_review_register($1,$2,p_summary=>$3) as value",
      [location, "2020-10-01", totals],
    );
  expect(await summary(site, true)).toMatchObject({ gross: "120101", net: "100099" });
  expect((await summary()).workers.filter(({ figures }) => figures !== null)).toHaveLength(2);
  expect(
    await partial(
      [
        {
          employeeId: worker,
          code: "T-1",
          effectiveFrom: "2020-10-01",
          category: "worker",
          method: "hourly",
          monthlyBasic: "120001",
          monthlyMinutes: 12000,
          salaryDays: 25,
          standardDailyMinutes: 480,
        },
      ],
      "structures",
    ),
  ).toEqual([expect.objectContaining({ status: "saved" })]);
  const configured = (await summary()).workers;
  expect(
    configured.some(
      ({ structure }) =>
        (structure as { standard_daily_minutes?: number } | null)?.standard_daily_minutes === 480,
    ),
  ).toBe(true);
  await role(manager);
  await expect(summary(otherSite)).rejects.toThrow(/Payroll access denied/);
  await role("", "anon");
  await expect(summary()).rejects.toThrow(/permission denied/);
});

it("allows GPS-free manual recording only for verified staff with their own location grant", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261213163000_manual_attendance_permissions.sql", "utf8"),
  );
  const office = await query<string>(
    "select id as value from public.sites where department='head_office'",
  );
  const manualSite = "00000000-0000-4000-8000-000000001630";
  const { today, past, tomorrow, period } = await query<{
    today: string;
    past: string;
    tomorrow: string;
    period: string;
  }>(`select jsonb_build_object('today',d,'past',d-1,'tomorrow',d+1,'period',date_trunc('month',d)::date) as value
     from (select (now() at time zone 'Asia/Dhaka')::date d) x`);
  await db.query(
    "insert into public.sites(id,name,code) values($1,'Manual Attendance Test','MNL-T')",
    [manualSite],
  );
  const siteWorkers = Array.from(
    { length: 4 },
    (_, index) => `00000000-0000-4000-8000-00000000164${index}`,
  );
  const officeWorkers = Array.from(
    { length: 4 },
    (_, index) => `00000000-0000-4000-8000-00000000165${index}`,
  );
  for (const [location, workers] of [
    [manualSite, siteWorkers],
    [office, officeWorkers],
  ] as const) {
    await db.query(
      "insert into public.employees(id,employee_code,full_name,site_id,joining_date) select id,right(id::text,6),'Synthetic Manual Worker',$2,$3 from unnest($1::uuid[]) id",
      [workers, location, past],
    );
  }
  const permission = (
    location: string,
    user: string | null = null,
    enabled: boolean | null = null,
  ) =>
    query("select public.manual_attendance_permission($1,$2,$3) as value", [
      location,
      user,
      enabled,
    ]);
  const entry = (employeeId: string, date = today) => ({
    employeeId,
    date,
    regularMinutes: 0,
    additionalMinutes: 1,
    overtimeMinutes: 0,
    status: "present",
    punches: { mi: 0, mo: 1 },
    remarks: "Reviewed shift register",
  });
  const manual = (
    location: string,
    action: string,
    rows: unknown[] = [],
    month = period,
    overtime = false,
  ) =>
    query("select public.historical_attendance_request($1,$2,$3,$4,$5) as value", [
      location,
      month,
      action,
      JSON.stringify(rows),
      overtime,
    ]);
  const officeEntry = (employeeId: string) => ({
    employeeId,
    status: "absent",
    remarks: "Reviewed office register",
  });
  const head = (day: string, action: string, rows: unknown[]) =>
    query("select public.head_office_attendance($1,$2,$3,$4) as value", [
      office,
      day,
      action,
      JSON.stringify(rows),
    ]);

  await role("", "anon");
  await expect(permission(manualSite)).rejects.toThrow(/permission denied/);
  await role(developer);
  for (const [user, position] of [
    [admin, "admin"],
    [manager, "manager"],
  ] as const) {
    await query(
      "select public.manage_account($1,'active',$2,array['site_office','head_office'],array[$3]::uuid[]) as value",
      [user, position, manualSite],
    );
  }
  expect(await permission(manualSite)).toEqual({ allowed: true });
  expect(await permission(office)).toEqual({ allowed: true });
  await expect(permission(otherSite, manager, true)).rejects.toThrow(/work location access/);
  expect(await manual(manualSite, "manual_save", [entry(siteWorkers[0]!)])).toEqual({ saved: 1 });
  expect(await head(today, "save", [officeEntry(officeWorkers[0]!)])).toEqual({ changed: 1 });

  for (const [index, user] of [admin, manager].entries()) {
    await role(user);
    expect(await permission(manualSite)).toEqual({ allowed: false });
    expect(await permission(office)).toEqual({ allowed: false });
    await expect(permission(manualSite, user, true)).rejects.toThrow(/Developer access/);
    await expect(
      manual(manualSite, "manual_check", [entry(siteWorkers[index + 1]!)]),
    ).rejects.toThrow(/Manual Attendance permission/);
    await expect(
      manual(manualSite, "manual_save", [entry(siteWorkers[index + 1]!)]),
    ).rejects.toThrow(/Manual Attendance permission/);
    await expect(
      head(today, "save", [{ ...officeEntry(officeWorkers[index + 1]!), source: "excel" }]),
    ).rejects.toThrow(/Manual Attendance permission/);
    await expect(
      db.query("select * from payroll_private.manual_attendance_access"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("insert into payroll_private.historical_attendance(site_id) values($1)", [
        manualSite,
      ]),
    ).rejects.toThrow(/permission denied/);
    await role(developer);
    expect(await permission(manualSite, user, true)).toEqual({ enabled: true, eligible: true });
    expect(await permission(office, user, true)).toEqual({ enabled: true, eligible: true });
    await role(user);
    expect(await permission(manualSite)).toEqual({ allowed: true });
    expect(await manual(manualSite, "manual_check", [entry(siteWorkers[index + 1]!)])).toEqual([
      null,
    ]);
    expect(await manual(manualSite, "manual_save", [entry(siteWorkers[index + 1]!)])).toEqual({
      saved: 1,
    });
    await expect(
      manual(manualSite, "manual_save", [entry(siteWorkers[index + 1]!)]),
    ).rejects.toThrow(/already exists/);
    expect(
      await manual(
        manualSite,
        "manual_save",
        [entry(siteWorkers[index + 1]!, past)],
        past.slice(0, 7) + "-01",
      ),
    ).toEqual({ saved: 1 });
    expect(await head(today, "save", [officeEntry(officeWorkers[index + 1]!)])).toEqual({
      changed: 1,
    });
    expect(await head(past, "save", [officeEntry(officeWorkers[index + 1]!)])).toEqual({
      changed: 1,
    });
    await expect(head(tomorrow, "save", [officeEntry(officeWorkers[index + 1]!)])).rejects.toThrow(
      /earlier date/,
    );
  }
  await role(manager);
  await expect(manual(otherSite, "manual_roster")).rejects.toThrow(/Manual Attendance permission/);
  await expect(
    manual(manualSite, "manual_save", [entry(siteWorkers[3]!)], period, true),
  ).rejects.toThrow(/overtime follows/);
  await expect(
    head(today, "save", [{ ...officeEntry(officeWorkers[3]!), status: "present", checkIn: 1440 }]),
  ).rejects.toThrow(/times/);
  await role(developer);
  await permission(manualSite, manager, false);
  await query(
    "select public.manage_account($1,'active','manager',array['site_office'],array[$2]::uuid[]) as value",
    [manager, manualSite],
  );
  await role(manager);
  expect(await permission(manualSite)).toEqual({ allowed: false });
  await expect(head(today, "save", [officeEntry(officeWorkers[3]!)])).rejects.toThrow(
    /Head Office access required/,
  );

  await db.exec("reset role");
  await db.query("update auth.users set email_confirmed_at=null where id=$1", [admin]);
  await role(admin);
  expect(await permission(manualSite)).toEqual({ allowed: false });
  await expect(manual(manualSite, "manual_save", [entry(siteWorkers[3]!)])).rejects.toThrow(
    /Manual Attendance permission/,
  );

  await db.exec("reset role");
  await db.query(
    "insert into payroll_private.periods(site_id,month,actor) values ($1,$3,$4),($2,$3,$4) on conflict do nothing",
    [manualSite, office, period, developer],
  );
  await db.query(
    `insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor)
    values ($1,$2,$3,'approved','manual-lock-test','{}',100,$4),($5,$6,$3,'approved','manual-lock-office','{}',100,$4)`,
    [siteWorkers[3], manualSite, period, developer, officeWorkers[3], office],
  );
  await role(developer);
  await expect(manual(manualSite, "manual_save", [entry(siteWorkers[3]!)])).rejects.toThrow(
    /already approved/,
  );
  await expect(head(today, "save", [officeEntry(officeWorkers[3]!)])).rejects.toThrow(
    /Finalized payroll/,
  );
  for (const mode of ["individual", "team", "qr", "custom"]) {
    await expect(
      query(
        `select public.submit_attendance(gen_random_uuid(),$1,null,$2,'final_out',
       array[$3]::uuid[],null,null,null,null,null) as value`,
        [site, mode, worker],
      ),
    ).rejects.toThrow(/location reading is required/i);
  }
  const audit = await query<{ actor: string; source: string; recordedAt: string }[]>(
    `select jsonb_agg(jsonb_build_object('actor',actor_id,'source',details->>'source','recordedAt',details->>'recordedAt')) as value
      from public.audit_logs where action='site_office_manual_attendance_saved'
        and subject_id=any($1) and details->>'site'=$2 and details->>'day'=$3 and not (details?'gps')`,
    [siteWorkers.slice(0, 3), manualSite, today],
  );
  expect(audit.map(({ actor }) => actor).sort()).toEqual([developer, manager, admin].sort());
  expect(audit.every(({ source, recordedAt }) => source === "manual" && !!recordedAt)).toBe(true);
});

it("projects saved daily earnings only to payroll viewers with access to the complete scope", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261213173000_monthly_register_staff_type.sql", "utf8"),
  );
  const good = "00000000-0000-4000-8000-000000001731";
  const scoped = "00000000-0000-4000-8000-000000001732";
  const office = await query<string>(
    "select id as value from public.sites where department='head_office'",
  );
  const officeWorker = "00000000-0000-4000-8000-000000001733";
  const selectedMonth = "2021-12-01";
  await db.query(
    `insert into public.employees(id,employee_code,full_name,site_id,staff_type,designation)
    values ($1,'MATRIX-1','Stored Salary',$4,'Rigger','Supervisor'),($2,'MATRIX-2','Restricted Salary',$4,null,'CM'),
      ($3,'MATRIX-3','Office Classification',$5,'Site Engineer','Project Manager')`,
    [good, scoped, officeWorker, site, office],
  );
  await db.query(
    "insert into payroll_private.periods(site_id,month,actor) values($1,$2,$3) on conflict do nothing",
    [site, selectedMonth, developer],
  );
  await db.query(
    `insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor,scope_sites) values
    ($1,$3,$4,'historical','register-explicit-zero','{"dailyEarnings":["0",null,"250"]}',250,$5,array[$3]::uuid[]),
    ($2,$3,$4,'approved','register-scoped','{"days":[{"date":"2021-12-01","actualMinutes":60,"regularEarnings":"1500","overtimeEarnings":"0"}]}',1500,$5,array[$3,$6]::uuid[])`,
    [good, scoped, site, selectedMonth, developer, otherSite],
  );
  const read = (location = site, employees = [good, scoped]) =>
    query<{ employeeId: string; staffType: string | null; calculation: unknown }[]>(
      "select public.payroll_monthly_register_days($1,$2,$3) as value",
      [location, selectedMonth, employees],
    );
  await role("", "anon");
  await expect(read()).rejects.toThrow(/permission denied/);
  await role(developer);
  await query("select public.head_office_attendance($1,$2,'save',$3) as value", [
    office,
    selectedMonth,
    JSON.stringify([
      { employeeId: officeWorker, status: "absent", remarks: "Verified historical report fixture" },
    ]),
  ]);
  expect(
    await query("select public.head_office_report($1,$2,$2) as value", [office, selectedMonth]),
  ).toEqual([
    expect.objectContaining({
      id: officeWorker,
      staffType: "Site Engineer",
      designation: "Project Manager",
    }),
  ]);
  await query("select public.historical_attendance_request($1,$2,'manual_save',$3) as value", [
    site,
    selectedMonth,
    JSON.stringify([
      {
        employeeId: good,
        date: selectedMonth,
        regularMinutes: 0,
        additionalMinutes: 0,
        overtimeMinutes: 0,
        status: "absent",
        remarks: "Verified historical attendance fixture",
      },
    ]),
  ]);
  expect(
    await query("select public.reviewed_attendance_days($1,$2,$2,$3) as value", [
      site,
      selectedMonth,
      good,
    ]),
  ).toEqual([
    expect.objectContaining({
      attendanceEmployee: expect.objectContaining({
        staffType: "Rigger",
        designation: "Supervisor",
      }),
    }),
  ]);

  expect(await read()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        employeeId: good,
        staffType: "Rigger",
        calculation: expect.objectContaining({ dailyEarnings: ["0", null, "250"] }),
      }),
      expect.objectContaining({
        employeeId: scoped,
        staffType: null,
        calculation: expect.objectContaining({
          days: [expect.objectContaining({ regularEarnings: "1500" })],
        }),
      }),
    ]),
  );
  expect(await read(office, [officeWorker])).toEqual([
    expect.objectContaining({
      employeeId: officeWorker,
      staffType: "Site Engineer",
      calculation: null,
    }),
  ]);
  await query(
    "select public.manage_account($1,'active','manager',array['site_office'],array[$2]::uuid[]) as value",
    [manager, site],
  );
  await query(
    "select public.manage_work_location_permissions($1,$2,array[]::text[],null) as value",
    [site, manager],
  );
  await role(manager);
  await expect(read()).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view']::text[],null) as value",
    [site, manager],
  );
  await role(manager);
  expect(await read()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        employeeId: good,
        calculation: expect.objectContaining({ dailyEarnings: ["0", null, "250"] }),
      }),
      expect.objectContaining({ employeeId: scoped, calculation: null }),
    ]),
  );
  await expect(read(office, [officeWorker])).rejects.toThrow(/Payroll access denied/);
  await expect(
    query("select public.monthly_salary_workbook($1,$2) as value", [site, selectedMonth]),
  ).rejects.toThrow(/Payroll access denied/);
});

it("keeps a transferred salary at its owning location and preserves the saved input basis", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261213181500_monthly_register_reconciliation.sql", "utf8"),
  );
  const worker = "00000000-0000-4000-8000-000000001732";
  const month = "2021-12-01";
  await db.query("update public.employees set site_id=$1 where id=$2", [otherSite, worker]);
  await db.query(
    `with batch as (
      insert into public.attendance_batches(client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified)
      values (gen_random_uuid(),$2,'individual','morning_in',$3,$4,24,91,true)
      returning id
    )
    insert into public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by,status)
    select id,$1,$2,$3,'morning_in','2021-12-01T01:00:00Z',$4,'confirmed' from batch`,
    [worker, site, month, developer],
  );
  await role(developer);
  const read = (location: string) =>
    query("select public.payroll_monthly_register_days($1,$2,$3) as value", [
      location,
      month,
      [worker],
    ]);
  expect(await read(otherSite)).toEqual([
    expect.objectContaining({
      employeeId: worker,
      payrollHere: false,
      net: null,
      calculation: null,
    }),
  ]);
  expect(await read(site)).toEqual([
    expect.objectContaining({
      employeeId: worker,
      payrollHere: true,
      net: "1500",
      calculation: expect.objectContaining({
        days: [expect.objectContaining({ actualMinutes: 60, regularEarnings: "1500" })],
      }),
    }),
  ]);
  const workbook = (location: string) =>
    query("select public.monthly_salary_workbook($1,$2) as value", [location, month]);
  expect(await workbook(otherSite)).toEqual([]);
  expect(await workbook(site)).toEqual(
    expect.arrayContaining([expect.objectContaining({ employee_id: worker, net: "1500" })]),
  );
  const liveDays = (location: string) =>
    query<unknown[][]>("select public.attendance_days($1,$1,$2,$3) as value", [
      month,
      location,
      worker,
    ]);
  const [original] = await liveDays(site);
  expect(original?.slice(0, 7)).toEqual([worker, month, 1638320400, null, null, null, false]);
  expect(original?.[7]).toEqual({
    code: "MATRIX-2",
    name: "Restricted Salary",
    designation: "CM",
    staffType: null,
  });
  expect(await liveDays(otherSite)).toEqual([]);
  await role(manager);
  await expect(read(otherSite)).rejects.toThrow(/Payroll access denied/);
  expect(await read(site)).toEqual([
    expect.objectContaining({
      employeeId: worker,
      payrollHere: null,
      net: null,
      calculation: null,
    }),
  ]);
});

it("preserves independent classification through the restricted employee payment importer", async () => {
  const values = JSON.stringify([
    {
      employee_code: "000017",
      full_name: "Synthetic Worker",
      designation: "Supervisor",
      staff_type: " Rigger ",
      department: "Operations",
      employment_type: "daily",
      mobile_number: "",
    },
  ]);
  const importWorkers = () =>
    query("select public.import_employees_with_payment($1,$2) as value", [site, values]);
  await role(manager);
  await expect(importWorkers()).rejects.toThrow(/Employee payment access required/);
  await role(developer);
  expect(await importWorkers()).toEqual([{ employee_code: "000017" }]);
  expect(await importWorkers()).toEqual([]);
  expect(
    await query(
      "select jsonb_build_object('type',staff_type,'designation',designation) as value from public.employees where employee_code='000017'",
    ),
  ).toEqual({ type: "Rigger", designation: "Supervisor" });
});

it("validates workbook punches, breaks and supplied hours without weakening duplicate or payroll locks", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261214103000_historical_workbook_shift_hours.sql", "utf8"),
  );
  const worker = "00000000-0000-4000-8000-000000002001";
  const month = "2020-05-01";
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id) values($1,'SHIFT-WORKBOOK','Synthetic shift workbook worker',$2)",
    [worker, site],
  );
  const row = (date: string) => ({ employeeId: worker, date, status: "present" });
  const night = { mi: 1260, mo: 300, ai: null, fo: null };
  const mixed = {
    ...row("2020-05-01"),
    punches: night,
    breakMinutes: 60,
    totalMinutes: 420,
    regularMinutes: 300,
    overtimeMinutes: 120,
  };
  const onlyTimes = {
    ...row("2020-05-02"),
    punches: { mi: 420, mo: 720, ai: 840, fo: 1020 },
    breakMinutes: 120,
  };
  const onlyHours = {
    ...row("2020-05-03"),
    regularMinutes: 420,
    additionalMinutes: 0,
    overtimeMinutes: 0,
  };
  const wrong = { ...mixed, date: "2020-05-04", breakMinutes: 45 };
  const tooLong = { ...row("2020-05-05"), punches: { mi: 420, mo: 1380 }, totalMinutes: 960 };
  const ineligibleOvertime = {
    ...onlyTimes,
    date: "2020-05-06",
    regularMinutes: 420,
    overtimeMinutes: 60,
  };
  const call = (act: string, rows: object[], location = site, period = month) =>
    query("select public.historical_attendance_request($1,$2,$3,$4) as value", [
      location,
      period,
      act,
      JSON.stringify(rows),
    ]);
  await role(developer);
  expect(
    await call("check_excel", [mixed, onlyTimes, onlyHours, wrong, tooLong, ineligibleOvertime]),
  ).toEqual([
    {
      issue: null,
      hours: {
        regularMinutes: 300,
        additionalMinutes: 0,
        overtimeMinutes: 120,
        punches: { ...night, workbookValidated: true, breakMinutes: 60 },
      },
    },
    {
      issue: null,
      hours: expect.objectContaining({
        regularMinutes: 480,
        additionalMinutes: 0,
        overtimeMinutes: 0,
      }),
    },
    {
      issue: null,
      hours: { regularMinutes: 420, additionalMinutes: 0, overtimeMinutes: 0, punches: null },
    },
    { issue: expect.stringMatching(/do not match/), hours: null },
    { issue: expect.stringMatching(/maximum allowed/), hours: null },
    { issue: expect.stringMatching(/overtime exceeds/), hours: null },
  ]);
  await expect(call("save", [mixed, wrong])).rejects.toThrow(/Nothing in this batch was saved/);
  expect(await call("save", [mixed, onlyTimes, onlyHours])).toEqual({ saved: 3 });
  expect(await call("check", [mixed])).toEqual([expect.stringMatching(/already exists/)]);
  expect(await call("check", [wrong, wrong])).toEqual([
    expect.stringMatching(/more than once/),
    expect.stringMatching(/more than once/),
  ]);
  expect(
    await query("select public.reviewed_attendance_days($1,$2,$2,$3) as value", [
      site,
      month,
      worker,
    ]),
  ).toEqual([
    expect.objectContaining({
      date: month,
      regularMinutes: 300,
      additionalMinutes: 0,
      overtimeMinutes: 120,
      punches: expect.objectContaining({ workbookValidated: true, mo: 300 }),
    }),
  ]);
  await db.exec("reset role");
  await db.query(
    "insert into payroll_private.periods(site_id,month,actor) values($1,$2,$3) on conflict do nothing",
    [site, month, developer],
  );
  await db.query(
    `insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor,scope_sites)
    values ($1,$2,$3,'approved','historical-shift-test','{}',0,$4,array[$2]::uuid[])`,
    [worker, site, month, developer],
  );
  await role(developer);
  const finalized = { ...onlyTimes, date: "2020-05-08" };
  expect(await call("check", [finalized])).toEqual([
    expect.stringMatching(/already approved or paid/),
  ]);
  await expect(call("save", [finalized])).rejects.toThrow(/already approved or paid/);
});

it("validates per-date shifts and reviewed break exceptions through the Site Office RPC", async () => {
  await db.exec("reset role");
  await db.exec(readFileSync("supabase/migrations/20261214115000_site_office_shifts.sql", "utf8"));
  const subject = "00000000-0000-4000-8000-000000002051";
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id) values ($1,'SHIFT-CHECK','Synthetic Shift Test',$2)",
    [subject, site],
  );
  const row = (date: string, shiftType: "day" | "night") => ({
    employeeId: subject,
    date,
    status: "present",
    shiftType,
  });
  const call = (action: string, rows: object[]) =>
    query<unknown[]>("select public.historical_attendance_request($1,$2,$3,$4) as value", [
      site,
      "2020-12-01",
      action,
      JSON.stringify(rows),
    ]);
  const night = {
    ...row("2020-12-31", "night"),
    punches: { mi: 1200, mo: 0, ai: 60, fo: 420 },
    breakMinutes: 60,
  };
  const day = {
    ...row("2020-12-01", "day"),
    punches: { mi: 420, mo: 720, ai: 840, fo: 1020 },
    breakMinutes: 120,
  };
  const six = { ...row("2020-12-02", "night"), punches: { mi: 1200, mo: 0, ai: 60, fo: 360 } };
  const unknownBreak = { ...row("2020-12-04", "night"), punches: { mi: 1200, mo: 300 } };
  const workedBreak = {
    ...row("2020-12-03", "night"),
    punches: { mi: 1200, mo: 300 },
    regularMinutes: 480,
    overtimeMinutes: 60,
    breakMinutes: 0,
    exceptionReason: "Supervisor reviewed continuous security cover",
    exceptionConfirmed: true,
  };
  const hours = {
    ...row("2020-12-05", "day"),
    regularMinutes: 480,
    additionalMinutes: 0,
    overtimeMinutes: 0,
  };
  await role(developer);
  expect(await call("check_excel", [day, six, night, unknownBreak, workedBreak, hours])).toEqual([
    {
      issue: null,
      hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 0, shiftType: "day" }),
    },
    {
      issue: null,
      hours: expect.objectContaining({
        regularMinutes: 480,
        overtimeMinutes: 60,
        shiftType: "night",
      }),
    },
    {
      issue: null,
      hours: expect.objectContaining({
        regularMinutes: 480,
        overtimeMinutes: 120,
        shiftType: "night",
      }),
    },
    { issue: expect.stringMatching(/actual break duration/), hours: null },
    { issue: null, hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 60 }) },
    { issue: null, hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 0 }) },
  ]);
  expect(await call("check_excel", [{ ...workedBreak, exceptionConfirmed: false }])).toEqual([
    { issue: expect.stringMatching(/require payroll approval access/), hours: null },
  ]);
  const changedBreakdown = {
    ...night,
    date: "2020-12-06",
    regularMinutes: 420,
    additionalMinutes: 60,
    overtimeMinutes: 120,
  };
  expect(await call("check_excel", [{ ...changedBreakdown, importMode: "calculate" }])).toEqual([
    { issue: expect.stringMatching(/breakdown differs/), hours: null },
  ]);
  expect(await call("check_excel", [{ ...night, importMode: "calculate" }])).toEqual([
    { issue: null, hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 120 }) },
  ]);
  expect(
    await call("check_excel", [
      {
        ...changedBreakdown,
        importMode: "use_hours",
        exceptionReason: "Supervisor reviewed an independent shift classification",
        exceptionConfirmed: true,
      },
    ]),
  ).toEqual([
    {
      issue: null,
      hours: expect.objectContaining({
        regularMinutes: 420,
        additionalMinutes: 60,
        overtimeMinutes: 120,
      }),
    },
  ]);
  expect(await call("save", [day, six, night, workedBreak, hours])).toEqual({ saved: 5 });
  expect(await call("check", [night])).toEqual([expect.stringMatching(/already exists/)]);
  await db.exec("reset role");
  const { rows } = await db.query(
    `select work_date::text as day,shift_type as shift,actual_break_minutes as break,
      to_char(shift_ended_at at time zone 'Asia/Dhaka','YYYY-MM-DD HH24:MI') as ended,overtime_reviewed
    from payroll_private.historical_attendance where employee_id=$1 order by work_date`,
    [subject],
  );
  expect(rows[0]).toMatchObject({ shift: "day", break: 120 });
  expect(rows[3]).toMatchObject({ shift: "day", break: null, ended: null });
  expect(rows[4]).toMatchObject({
    day: "2020-12-31",
    shift: "night",
    break: 60,
    ended: "2021-01-01 07:00",
    overtime_reviewed: false,
  });
  const audited = await query<number>(
    "select count(*)::int as value from payroll_private.audit where action='historical_shift_exception' and subject=$1",
    [subject],
  );
  expect(audited).toBe(1);
});

it("keeps live Night Shift work dates, real timestamps, GPS and idempotency across midnight", async () => {
  await db.exec("reset role");
  const subject = "00000000-0000-4000-8000-000000002052";
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id) values ($1,'SHIFT-LIVE','Synthetic Shift QR',$2)",
    [subject, site],
  );
  await db.query(
    "update public.sites set latitude=23.8,longitude=90.4,boundary_type='circle',radius_m=200 where id=$1",
    [site],
  );
  const signature =
    "public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)";
  const rpc = await query<string>(
    `select pg_get_functiondef('${signature}'::regprocedure) as value`,
  );
  // Only the isolated test changes the server clock in the function definition.
  const fixedClock = async (clock: string) => {
    await db.exec("reset role");
    await db.exec(rpc.replaceAll("now()", `'${clock}'::timestamptz`));
    await role(developer);
  };
  const date = "2020-12-31";
  const submit = (
    ref: number,
    event: string,
    lat: number | null = 23.8,
    accuracy = 5,
    age = 10,
    workDate = date,
  ) =>
    query(
      "select public.submit_site_shift_attendance($1,$2,null,'qr',$3,$4,$5,90.4,$6,array[]::text[],$7,'night',$8) as value",
      [
        `00000000-0000-4000-8000-0000000020${ref}`,
        site,
        event,
        [subject],
        lat,
        accuracy,
        age,
        workDate,
      ],
    );
  await fixedClock("2020-12-31 20:00+06");
  await expect(submit(61, "morning_in", null)).rejects.toThrow(/location reading is required/);
  await expect(submit(61, "morning_in", 23.9)).rejects.toThrow(/outside the site boundary/);
  await expect(submit(61, "morning_in", 23.8, 5, 601)).rejects.toThrow(/too old/);
  expect(await submit(61, "morning_in")).toMatchObject({ recorded: 1, gps_verified: true });
  await fixedClock("2021-01-01 00:00+06");
  expect(await submit(62, "morning_out")).toMatchObject({ recorded: 1 });
  await fixedClock("2021-01-01 01:00+06");
  expect(await submit(63, "afternoon_in")).toMatchObject({ recorded: 1 });
  await fixedClock("2021-01-01 07:00+06");
  await expect(submit(64, "final_out", 23.8, 5, 10, "2021-01-01")).rejects.toThrow(
    /shift has changed/,
  );
  expect(await submit(64, "final_out")).toMatchObject({ recorded: 1 });
  expect(await submit(64, "final_out")).toMatchObject({ duplicate: true });
  const [day] = await query<unknown[][]>("select public.attendance_days($1,$1,$2,$3) as value", [
    date,
    site,
    subject,
  ]);
  expect(day?.slice(0, 6)).toEqual([subject, date, 1609423200, 1609437600, 1609441200, 1609462800]);
  expect(day?.[8]).toBe("night");
  await db.exec("reset role");
  await db.exec(rpc);
});

it("archives both legacy Department snapshots and retires only the employee column", async () => {
  await db.exec("reset role");
  const subject = "00000000-0000-4000-8000-000000002054";
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id,department,staff_type,designation) values ($1,'000054','Synthetic Classification',$2,'Mechanical','Rigger','Supervisor')",
    [subject, site],
  );
  await db.exec(
    readFileSync("supabase/migrations/20261214115100_employee_staff_type_transition.sql", "utf8"),
  );
  await role(developer);
  const register = () =>
    query<{ workers: { id: string; staff_type?: string; designation: string }[] }>(
      "select public.payroll_review_register($1,$2,0,'Rigger') as value",
      [site, "2020-12-01"],
    );
  expect((await register()).workers).toContainEqual(
    expect.objectContaining({ id: subject, staff_type: "Rigger", designation: "Supervisor" }),
  );
  await expect(
    query("select count(*) as value from payroll_private.legacy_employee_departments"),
  ).rejects.toThrow(/permission denied/);
  await db.exec("reset role");
  await db.query("update public.employees set department='Civil' where id=$1", [subject]);
  await db.exec(
    readFileSync("supabase/migrations/20261214115200_retire_employee_department.sql", "utf8"),
  );
  expect(
    await query(
      "select jsonb_agg(legacy_department order by phase) as value from payroll_private.legacy_employee_departments where employee_id=$1",
      [subject],
    ),
  ).toEqual(["Civil", "Mechanical"]);
  await expect(
    db.query("select department from public.employees where id=$1", [subject]),
  ).rejects.toThrow(/does not exist/);
  expect(
    await query("select site.department as value from public.sites site where id=$1", [site]),
  ).toBe("site_office");
  await role(developer);
  expect((await register()).workers).toContainEqual(
    expect.objectContaining({ id: subject, staff_type: "Rigger", designation: "Supervisor" }),
  );
  const next = [
    {
      employee_code: "000055",
      full_name: "Synthetic Staff",
      staff_type: "Welder",
      designation: "CM",
      employment_type: "daily",
      mobile_number: "",
    },
  ];
  expect(
    await query("select public.import_employees_with_payment($1,$2) as value", [
      site,
      JSON.stringify(next),
    ]),
  ).toEqual([{ employee_code: "000055" }]);
  expect(
    await query(
      "select jsonb_build_array(staff_type,designation) as value from public.employees where employee_code='000055'",
    ),
  ).toEqual(["Welder", "CM"]);
});

it("adds effective-dated shift rules and reviews saved Excel shifts without replacing evidence", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync(
      "supabase/migrations/20261215100000_site_shift_verification_corrections.sql",
      "utf8",
    ),
  );
  const subject = "00000000-0000-4000-8000-000000002054";
  const workDate = "2020-12-13";
  const earlier = "2020-12-12";
  const policy = {
    morningOpen: "06:30",
    morningStart: "07:00",
    morningEnd: "12:00",
    afternoonOpen: "13:30",
    afternoonStart: "14:00",
    regularEnd: "17:00",
    overtimeThreshold: "17:30",
    overtimeMethod: "after_threshold",
    graceMin: 0,
    maxDailyMinutes: 720,
    photoWindowMin: 20,
    teamMaxSize: 20,
  };
  const before = await query("select policy as value from public.sites where id=$1", [site]);
  const savePolicy = () =>
    query("select public.save_site_shift_policy($1,$2,$3) as value", [
      site,
      earlier,
      JSON.stringify(policy),
    ]);
  const review = (day = workDate) =>
    query<{ id: string; locked: boolean }[]>(
      "select public.review_saved_attendance_shifts($1,$2) as value",
      [site, day],
    );
  const assign = (shift: "day" | "night", ids: string[], day = workDate) =>
    query("select public.review_saved_attendance_shifts($1,$2,$3,$4,$5) as value", [
      site,
      day,
      ids,
      shift,
      "Verified against original workbook",
    ]);
  const evidence = { mi: 420, mo: 720, ai: 840, fo: 1020, workbookValidated: true };
  await db.query(
    `insert into payroll_private.historical_attendance(
      site_id,employee_id,work_date,regular_minutes,additional_minutes,overtime_minutes,
      attendance_status,overtime_reviewed,reviewed_by,source,punches)
    values ($1,$2,$3,480,0,0,'present',false,$4,'excel',$5),
      ($1,$2,$6,480,0,0,'present',false,$4,'excel',null)`,
    [site, subject, workDate, developer, JSON.stringify(evidence), earlier],
  );
  await role(manager);
  await expect(savePolicy()).rejects.toThrow(/settings access/);
  await expect(review()).rejects.toThrow(/permission|access/i);

  await role(developer);
  await savePolicy();
  expect(
    await query(
      "select policy->'normalRateOvertime' as value from public.site_policy_versions where site_id=$1 and effective_from=$2",
      [site, earlier],
    ),
  ).toBe(true);
  expect(await query("select policy as value from public.sites where id=$1", [site])).toEqual(
    before,
  );
  const [saved] = await review();
  expect(saved?.locked).toBe(false);
  await expect(assign("night", [saved!.id])).rejects.toThrow(/saved times/);
  await expect(assign("day", [saved!.id, "00000000-0000-4000-8000-000000099999"])).rejects.toThrow(
    /outside this site/,
  );
  expect(await review()).toHaveLength(1);
  expect(await assign("day", [saved!.id])).toEqual({ updated: 1 });
  expect(await review()).toEqual([]);
  await expect(assign("day", [saved!.id])).rejects.toThrow(/changed/);

  await db.exec("reset role");
  expect(
    await query(
      `select jsonb_build_array(shift_type,punches,regular_minutes,overtime_reviewed,
    shift_started_at,shift_ended_at) as value from payroll_private.historical_attendance where id=$1`,
      [saved!.id],
    ),
  ).toEqual(["day", evidence, 480, false, null, null]);
  expect(
    await query(
      "select count(*)::int as value from public.audit_logs where action='historical_attendance_shift_assigned' and subject_id=$1",
      [saved!.id],
    ),
  ).toBe(1);
  expect(
    await query(
      "select has_function_privilege('anon','public.review_saved_attendance_shifts(uuid,date,uuid[],text,text)','execute') as value",
    ),
  ).toBe(false);
});

it("checks adjacent work dates and preserves recorded evidence during an audited shift change", async () => {
  await db.exec("reset role");
  await db.exec(readFileSync("supabase/migrations/20261215110000_dynamic_site_shifts.sql", "utf8"));
  const subject = "00000000-0000-4000-8000-000000002054";
  const midnight = "2020-12-16";
  await db.query(
    `
    insert into payroll_private.historical_attendance(
      site_id,employee_id,work_date,regular_minutes,additional_minutes,overtime_minutes,
      attendance_status,overtime_reviewed,reviewed_by,source,shift_type,shift_started_at,shift_ended_at)
    values ($1,$2,'2020-12-15',480,0,120,'present',false,$3,'excel','night',
      '2020-12-15 20:00:00+06','2020-12-16 07:00:00+06')`,
    [site, subject, developer],
  );
  const overlaps = (starts: string, ends: string) =>
    query("select payroll_private.adjacent_shift_overlap($1,$2,$3,$4) as value", [
      subject,
      midnight,
      starts,
      ends,
    ]);
  expect(await overlaps("2020-12-16 06:30:00+06", "2020-12-16 12:00:00+06")).toBe(true);
  expect(await overlaps("2020-12-16 07:00:00+06", "2020-12-16 12:00:00+06")).toBe(false);
  const attendance = (start: number) =>
    query<Array<{ issue: string | null }>>(
      "select public.historical_attendance_request($1,$2,'check_excel',$3) as value",
      [
        site,
        "2020-12-01",
        JSON.stringify([
          {
            employeeId: subject,
            date: midnight,
            shiftType: "day",
            status: "present",
            importMode: "calculate",
            punches: { mi: start, mo: 720, ai: 840, fo: 1020 },
            breakMinutes: 120,
          },
        ]),
      ],
    );
  await role(developer);
  expect((await attendance(390))[0]?.issue).toMatch(/overlap/);
  expect((await attendance(420))[0]?.issue).toBeNull();
  const [row] = await query<Array<{ id: string; shiftType: string | null }>>(
    "select public.review_saved_attendance_shifts($1,$2) as value",
    [site, "2020-12-12"],
  );
  expect(row?.shiftType).toBeNull();
  async function changeShift(shift: string) {
    return query("select public.review_saved_attendance_shifts($1,$2,$3,$4,$5) as value", [
      site,
      "2020-12-12",
      [row!.id],
      shift,
      "Supervisor verified the source",
    ]);
  }
  expect(await changeShift("day")).toEqual({ updated: 1 });
  expect(await changeShift("night")).toEqual({ updated: 1 });
  await db.exec("reset role");
  expect(
    await query(
      "select jsonb_build_array(shift_type,regular_minutes) as value from payroll_private.historical_attendance where id=$1",
      [row!.id],
    ),
  ).toEqual(["night", 480]);
  expect(
    await query(
      "select count(*)::int as value from public.audit_logs where subject_id=$1 and details->>'from'='day' and details->>'to'='night'",
      [row!.id],
    ),
  ).toBe(1);
});

it("uses the effective paid-break policy for two-punch imports, manual attendance and live QR", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261215120000_site_shift_paid_breaks.sql", "utf8"),
  );
  const paid = JSON.stringify({ nightBreakPaid: true });
  for (const [checkout, overtime] of [
    [240, 0],
    [300, 60],
    [360, 120],
    [420, 180],
  ]) {
    expect(
      await query(
        "select payroll_private.site_shift_work_minutes(jsonb_build_object('mi',1200,'fo',$1::int),$2,'night',null) as value",
        [checkout, paid],
      ),
    ).toEqual([480, 0, overtime, 1440 + checkout!, 1200, null]);
  }
  expect(
    await query(
      'select payroll_private.site_shift_work_minutes(\'{"mi":1200,"mo":0,"ai":60,"fo":300}\',\'{}\',\'night\',60) as value',
    ),
  ).toEqual([480, 0, 0, 1740, 1200, 60]);
  expect(
    await query(
      'select payroll_private.site_shift_work_minutes(\'{"mi":1200,"mo":0,"ai":60,"fo":240}\',$1,\'night\',60) as value',
      [paid],
    ),
  ).toEqual([480, 0, 0, 1680, 1200, 60]);
  expect(
    await query(
      'select payroll_private.site_shift_work_minutes(\'{"mi":420,"mo":720,"ai":840,"fo":1020}\',\'{"dayBreakPaid":true}\',\'day\',null) as value',
    ),
  ).toEqual([600, 0, 0, 1020, 420, 120]);

  const subject = "00000000-0000-4000-8000-000000002052";
  const period = "2021-01-01";
  const date = "2021-01-11";
  await db.query(
    "insert into public.site_policy_versions(site_id,policy,working_days,effective_from) values ($1,$2,array[0,1,2,3,4,5,6],$3)",
    [site, paid, period],
  );
  await role(developer);
  const check = (action: string, rows: object[]) =>
    query<Array<{ issue: string | null; hours: unknown }>>(
      "select public.historical_attendance_request($1,$2,$3,$4) as value",
      [site, period, action, JSON.stringify(rows)],
    );
  const base = {
    employeeId: subject,
    shiftType: "night",
    date,
    status: "present",
    punches: { mi: 1200, fo: 420 },
    regularMinutes: 480,
    overtimeMinutes: 180,
    additionalMinutes: 0,
  };
  expect(await check("check_excel", [{ ...base, importMode: "use_hours" }])).toEqual([
    { issue: null, hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 180 }) },
  ]);
  const manual = { ...base, date: "2021-01-08", remarks: "Confirmed original punch times" };
  expect(await check("manual_check", [manual])).toEqual([null]);
  expect(await check("manual_save", [manual])).toEqual({ saved: 1 });
  await db.exec("reset role");
  expect(
    await query(
      "select jsonb_build_array(regular_minutes,overtime_minutes,actual_break_minutes) as value from payroll_private.historical_attendance where employee_id=$1 and work_date=$2",
      [subject, manual.date],
    ),
  ).toEqual([480, 180, null]);
  const signature =
    "public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)";
  const rpc = await query<string>(
    `select pg_get_functiondef('${signature}'::regprocedure) as value`,
  );
  const fixedClock = async (clock: string) => {
    await db.exec("reset role");
    await db.exec(rpc.replaceAll("now()", `'${clock}'::timestamptz`));
    await role(developer);
  };
  const live = (ref: number, event: string) =>
    query(
      "select public.submit_site_shift_attendance($1,$2,null,'qr',$3,$4,23.8,90.4,5,array[]::text[],10,'night',$5) as value",
      [`00000000-0000-4000-8000-0000000020${ref}`, site, event, [subject], date],
    );
  await fixedClock("2021-01-11 20:00+06");
  expect(await live(81, "morning_in")).toMatchObject({ recorded: 1, gps_verified: true });
  await fixedClock("2021-01-12 04:00+06");
  expect(await live(82, "final_out")).toMatchObject({ recorded: 1, gps_verified: true });
  const rows = await query<unknown[][]>("select public.attendance_days($1,$1,$2,$3) as value", [
    date,
    site,
    subject,
  ]);
  expect(rows[0]?.slice(0, 8)).toEqual([
    subject,
    date,
    Date.parse("2021-01-11T20:00:00+06:00") / 1000,
    null,
    null,
    Date.parse("2021-01-12T04:00:00+06:00") / 1000,
    false,
    expect.any(Object),
  ]);
  await db.exec("reset role");
  await db.exec(rpc);
});

it("uses dated employee work policies, preserves recorded splits, and audits approved exceptions", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261215130000_employee_work_policies.sql", "utf8"),
  );
  const engineer = "00000000-0000-4000-8000-000000002052";
  const guard = "00000000-0000-4000-8000-000000002054";
  const period = "2021-02-01";
  const fixed = {
    method: "fixed",
    overtime: "manual",
    night: { start: "20:00", breakStart: "00:00", breakEnd: "01:00", end: "05:00", paid: true },
  };
  const recorded = { method: "recorded", overtime: "manual" };
  const configure = (ids: string[], policy: object) =>
    query("select public.save_employee_work_policy($1,$2,$3,$4) as value", [
      site,
      ids,
      period,
      JSON.stringify(policy),
    ]);
  await role(manager);
  await expect(configure([engineer], fixed)).rejects.toThrow(/administrator/);
  await role(developer);
  expect(await configure([engineer], fixed)).toBe(1);
  expect(await configure([guard], recorded)).toBe(1);
  const versions = () =>
    query<Array<{ employeeId: string; policy: unknown }>>(
      "select public.site_employee_work_policies($1,$2,$2) as value",
      [site, period],
    );
  expect(await versions()).toEqual([
    expect.objectContaining({ employeeId: engineer, policy: fixed }),
    expect.objectContaining({ employeeId: guard, policy: recorded }),
  ]);
  const date = "2021-02-08";
  const fixedRow = {
    employeeId: engineer,
    date,
    status: "present",
    shiftType: "night",
    punches: { mi: 1200, fo: 300 },
    regularMinutes: 480,
    additionalMinutes: 0,
    overtimeMinutes: 0,
    importMode: "use_hours",
  };
  const guardRow = {
    ...fixedRow,
    employeeId: guard,
    punches: { mi: 1200, fo: 420 },
    regularMinutes: 480,
    additionalMinutes: 90,
    overtimeMinutes: 90,
  };
  const check = (action: string, rows: object[]) =>
    query("select public.historical_attendance_request($1,$2,$3,$4) as value", [
      site,
      period,
      action,
      JSON.stringify(rows),
    ]);
  expect(await check("check_excel", [fixedRow, guardRow])).toEqual([
    { issue: null, hours: expect.objectContaining({ regularMinutes: 480, overtimeMinutes: 0 }) },
    {
      issue: null,
      hours: expect.objectContaining({
        regularMinutes: 480,
        additionalMinutes: 90,
        overtimeMinutes: 90,
      }),
    },
  ]);
  expect(await check("check_excel", [{ ...guardRow, regularMinutes: 700 }])).toEqual([
    { issue: expect.stringContaining("attendance span"), hours: null },
  ]);
  expect(await check("save", [fixedRow, guardRow])).toEqual({ saved: 2 });
  const decide = (minutes: number, reason: string) =>
    query("select public.decide_site_employee_overtime($1,$2,$3,$4,'approved',$5) as value", [
      site,
      guard,
      date,
      minutes,
      reason,
    ]);
  await expect(decide(90, "")).rejects.toThrow(/reason/);
  await expect(decide(91, "Reviewed guard register")).rejects.toThrow(/eligible minutes/);
  await decide(90, "Reviewed guard register");
  await db.exec("reset role");
  expect(
    await query(
      "select reason as value from public.overtime_approvals where employee_id=$1 and work_date=$2",
      [guard, date],
    ),
  ).toBe("Reviewed guard register");
  expect(
    await query("select payroll_private.employee_work_policy($1,$2,'2021-01-31') as value", [
      site,
      guard,
    ]),
  ).toBeNull();
  await role(developer);
  expect(
    await query("select public.save_employee_work_policy($1,$2,'2021-02-10',$3) as value", [
      site,
      [engineer],
      JSON.stringify({ ...fixed, night: { ...fixed.night, start: "19:00" } }),
    ]),
  ).toBe(1);
  await db.exec("reset role");
  const signature =
    "public.submit_site_shift_attendance(uuid,uuid,uuid,text,text,uuid[],double precision,double precision,double precision,text[],integer,text,date)";
  const rpc = await query<string>(
    `select pg_get_functiondef('${signature}'::regprocedure) as value`,
  );
  const fixClock = async (clock: string) => {
    await db.exec("reset role");
    await db.exec(rpc.replaceAll("now()", `'${clock}'::timestamptz`));
    await role(developer);
  };
  const live = (ref: number, event: string) =>
    query(
      "select public.submit_site_shift_attendance($1,$2,null,'qr',$3,$4,23.8,90.4,5,array[]::text[],10,'night','2021-02-10') as value",
      [`00000000-0000-4000-8000-0000000020${ref}`, site, event, [engineer]],
    );
  await fixClock("2021-02-10 19:00+06");
  expect(await live(91, "morning_in")).toMatchObject({ recorded: 1, gps_verified: true });
  await fixClock("2021-02-11 06:00+06");
  expect(await live(92, "final_out")).toMatchObject({ recorded: 1, gps_verified: true });
  await db.exec("reset role");
  await db.exec(rpc);
  await role(developer);
  const approveEngineer = (minutes: number) =>
    query(
      "select public.decide_site_employee_overtime($1,$2,'2021-02-10',$3,'approved','Exceptional night work') as value",
      [site, engineer, minutes],
    );
  await expect(approveEngineer(61)).rejects.toThrow(/eligible minutes/);
  await approveEngineer(60);
});

it("audits an extended Day Shift ending at midnight without shifting its Dec 12 work date", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261215140000_review_overnight_day_attendance.sql", "utf8"),
  );
  const subject = "00000000-0000-4000-8000-000000002099";
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id) values ($1,'DAY-EXTENDED','Synthetic Overnight Day',$2)",
    [subject, site],
  );
  const row = {
    employeeId: subject,
    date: "2026-12-12",
    shiftType: "day",
    status: "present",
    importMode: "use_hours",
    regularMinutes: 480,
    additionalMinutes: 0,
    overtimeMinutes: 420,
    totalMinutes: 900,
    punches: { mi: 420, mo: 720, ai: 840, fo: 0 },
  };
  const workDate = "2026-12-12";
  const review = (action: string, payload: object) =>
    query("select public.historical_attendance_request($1,'2026-12-01',$2,$3) as value", [
      site,
      action,
      JSON.stringify([{ ...payload, date: workDate }]),
    ]);
  await role(developer);
  expect(await review("check_excel", row)).toEqual([
    { issue: expect.stringContaining("following day"), hours: null },
  ]);
  const approved = {
    ...row,
    exceptionConfirmed: true,
    exceptionReason: "Approved extended work from the original record",
  };
  expect(await review("check_excel", { ...approved, exceptionConfirmed: false })).toEqual([
    { issue: expect.stringContaining("require payroll approval"), hours: null },
  ]);
  expect(
    await review("check_excel", { ...approved, overtimeMinutes: 421, totalMinutes: 901 }),
  ).toEqual([{ issue: expect.stringContaining("exceed the attendance span"), hours: null }]);
  expect(await review("check_excel", approved)).toEqual([
    {
      issue: null,
      hours: expect.objectContaining({
        shiftType: "day",
        regularMinutes: 480,
        overtimeMinutes: 420,
      }),
    },
  ]);
  expect(await review("save", approved)).toEqual({ saved: 1 });
  expect(await review("check_excel", approved)).toEqual([
    { issue: expect.stringContaining("already exists"), hours: null },
  ]);
  await db.exec("reset role");
  expect(
    await query(
      `select jsonb_build_array(shift_type,work_date,(shift_ended_at at time zone 'Asia/Dhaka')::text,
      regular_minutes,overtime_minutes,actual_break_minutes,overtime_reviewed) as value
      from payroll_private.historical_attendance where employee_id=$1`,
      [subject],
    ),
  ).toEqual(["day", workDate, "2026-12-13 00:00:00", 480, 420, 120, false]);
  expect(
    await query(
      "select count(*)::int as value from payroll_private.audit where action='historical_shift_exception' and subject=$1",
      [subject],
    ),
  ).toBe(1);
});

it("preserves punches and validates fixed monthly attendance under the existing write permissions", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261219110000_fixed_monthly_attendance.sql", "utf8"),
  );
  const staff = "00000000-0000-4000-8000-000000002201";
  const hourly = "00000000-0000-4000-8000-000000002202";
  await db.query(
    `insert into public.employees(id,employee_code,full_name,site_id)
     values ($1,'FIXED-PAY','Synthetic Fixed Salary',$3),($2,'ACTUAL-PAY','Synthetic Attendance Pay',$3)`,
    [staff, hourly, site],
  );
  const setPolicy = (overtime: string) =>
    query("select public.save_employee_work_policy($1,$2,'2021-03-01',$3) as value", [
      site,
      [staff],
      JSON.stringify({ method: "fixed_pay", overtime }),
    ]);
  await role(manager);
  await expect(setPolicy("manual")).rejects.toThrow(/administrator/);
  await role(developer);
  await expect(setPolicy("automatic")).rejects.toThrow(/manually approved/);
  expect(await setPolicy("manual")).toBe(1);
  const row = {
    employeeId: staff,
    date: "2021-03-12",
    shiftType: "day",
    status: "present",
    importMode: "use_hours",
    regularMinutes: 480,
    additionalMinutes: 0,
    overtimeMinutes: 0,
    totalMinutes: 480,
    punches: { mi: 840, mo: null, ai: null, fo: 1260 },
  };
  const call = (action: string, rows: object[]) =>
    query("select public.historical_attendance_request($1,'2021-03-01',$2,$3,$4) as value", [
      site,
      action,
      JSON.stringify(rows),
      !action.startsWith("manual_"),
    ]);
  expect(await call("check_excel", [{ ...row, employeeId: hourly }])).toMatchObject([
    { issue: expect.any(String), hours: null },
  ]);
  expect(await call("check_excel", [{ ...row, regularMinutes: 420 }])).toMatchObject([
    { issue: expect.stringContaining("8 payable hours"), hours: null },
  ]);
  expect(
    await call("check_excel", [
      row,
      {
        ...row,
        date: "2021-03-13",
        shiftType: undefined,
        punches: { mi: 840, mo: null, ai: null, fo: null },
      },
      { ...row, date: "2021-03-14", shiftType: undefined, punches: undefined },
    ]),
  ).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ issue: null })));
  expect(
    await call("save", [
      row,
      {
        ...row,
        date: "2021-03-13",
        shiftType: undefined,
        punches: { mi: 840, mo: null, ai: null, fo: null },
      },
      { ...row, date: "2021-03-14", shiftType: undefined, punches: undefined },
    ]),
  ).toEqual({ saved: 3 });
  expect(
    await call("manual_save", [
      {
        ...row,
        date: "2021-03-15",
        importMode: undefined,
        totalMinutes: undefined,
        remarks: "Reviewed historical punch log",
      },
    ]),
  ).toEqual({ saved: 1 });
  await db.exec("reset role");
  expect(
    await query(
      `select jsonb_agg(jsonb_build_array(regular_minutes, punches->>'mi', punches->>'fo',
        extract(epoch from shift_ended_at-shift_started_at)::int/60, overtime_reviewed) order by work_date) as value
     from payroll_private.historical_attendance where employee_id=$1`,
      [staff],
    ),
  ).toEqual([
    [480, "840", "1260", 420, false],
    [480, "840", null, null, false],
    [480, null, null, null, false],
    [480, "840", "1260", 420, false],
  ]);
});

it("exports the saved combined payroll fields without expanding salary permissions or changing snapshots", async () => {
  await db.exec("reset role");
  await db.exec(
    readFileSync("supabase/migrations/20261219140000_combined_payroll_workbook.sql", "utf8"),
  );
  const employee = "00000000-0000-4000-8000-000000001732";
  const another = "00000000-0000-4000-8000-000000002201";
  const period = "2021-12-01";
  const calculation = {
    advance: "100",
    deductions: "100",
    days: [
      {
        date: period,
        status: "present",
        attendanceSource: "live",
        actualMinutes: 420,
        regularMinutes: 480,
        regularPayableMinutes: 480,
        additionalMinutes: 0,
        eligibleOvertimeMinutes: 0,
        payableOvertimeMinutes: 0,
        payableMinutes: 480,
        regularEarnings: "1600",
        overtimeEarnings: "0",
        effectiveOvertimeRate: "300",
        confidential: "must not appear",
      },
    ],
  };
  await db.query(
    "update payroll_private.liabilities set calculation=$3 where employee_id=$1 and month=$2",
    [employee, period, JSON.stringify(calculation)],
  );
  await db.query(
    `insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor,scope_sites)
     values ($1,$2,$3,'historical','combined-test','{"dailyHours":[7,null,0],"dailyEarnings":["700",null,"0"]}',700,$4,array[$2]::uuid[])`,
    [another, site, period, developer],
  );
  const exportAt = (location: string) =>
    query("select public.monthly_salary_workbook($1,$2) as value", [location, period]);
  await role(developer);
  expect(await exportAt(site)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        employee_id: employee,
        calculation: expect.objectContaining({
          effectiveOvertimeRate: "300",
          days: [
            expect.objectContaining({
              actualMinutes: 420,
              payableMinutes: 480,
              regularPayableMinutes: 480,
            }),
          ],
        }),
      }),
      expect.objectContaining({
        employee_id: another,
        calculation: expect.objectContaining({ dailyHours: [7, null, 0] }),
      }),
    ]),
  );
  expect(JSON.stringify(await exportAt(site))).not.toContain("confidential");
  expect(await exportAt(otherSite)).toEqual([]);
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','reports','export']::text[],null) as value",
    [site, manager],
  );
  await role(manager);
  expect(await exportAt(site)).toEqual(
    expect.arrayContaining([expect.objectContaining({ employee_id: another })]),
  );
  expect(await exportAt(site)).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ employee_id: employee })]),
  );
  await role(developer);
  await query(
    "select public.manage_work_location_permissions($1,$2,array['view','reports']::text[],null) as value",
    [site, manager],
  );
  await role(manager);
  await expect(exportAt(site)).rejects.toThrow(/Payroll access denied/);
  await db.exec("reset role");
  expect(
    await query(
      "select calculation as value from payroll_private.liabilities where employee_id=$1 and month=$2",
      [employee, period],
    ),
  ).toEqual(calculation);
});

it("applies salary eligibility on an isolated upgraded schema and prevents access or changes outside scope", async () => {
  await db.exec("reset role");
  await db.query(
    "update public.site_policy_versions set effective_from='2026-12-25' where site_id=$1 and effective_from>='2026-12-26'",
    [site],
  );
  const rollout = "docs/sql/salary-eligibility";
  await db.exec(`create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text primary key, name text, statements text[])`);
  for (const migration of readdirSync("supabase/migrations").filter(
    (name) => name < "20261226120000",
  )) {
    await db.query("insert into supabase_migrations.schema_migrations(version) values($1)", [
      migration.split("_")[0],
    ]);
  }
  const queryDefinition =
    "select pg_get_functiondef('payroll_private.calculation_inputs(uuid,uuid,uuid,date,payroll_private.capability)'::regprocedure) as value";
  const originalInputs = await query<string>(queryDefinition);
  // The installed Night Shift query remains in place. Different indentation
  // at its historical CASE must not prevent the migration from running.
  const priorBoundary = "limit 1),'{}') || case\n      when hi.id is null";
  expect(originalInputs).toContain(priorBoundary);
  const installedInputs = originalInputs.replace(
    priorBoundary,
    "limit 1),'{}') || case\n\twhen hi.id is null",
  );
  await db.exec(
    installedInputs.replace("(now() at time zone 'Asia/Dhaka')::date", "date '2027-01-01'"),
  );
  const preflight = await db.exec(readFileSync(`${rollout}/01-preflight.sql`, "utf8"));
  expect(preflight.flatMap(({ rows }) => rows)).toContainEqual({
    daily_evidence_ready: true,
    storage_lock_ready: true,
    approval_boundary_ready: true,
    reviewed_import_ready: true,
  });
  await db.exec(readFileSync("supabase/migrations/20261226120000_salary_eligibility.sql", "utf8"));
  const postflight = await db.exec(readFileSync(`${rollout}/03-postflight.sql`, "utf8"));
  expect(postflight.flatMap(({ rows }) => rows)).toContainEqual({
    default_night_overtime_4am: true,
    paid_break_counts_at_4am: true,
    no_overtime_at_4am: true,
    overtime_accrues_after_4am: true,
  });
  const ledger = readFileSync(`${rollout}/04-record-history.sql`, "utf8");
  await db.exec(ledger);
  await db.exec(ledger);
  expect(
    await query(
      "select name as value from supabase_migrations.schema_migrations where version='20261226120000'",
    ),
  ).toBe("salary_eligibility");
  const employee = "00000000-0000-4000-8000-000000005001";
  const second = "00000000-0000-4000-8000-000000005002";
  const effectiveFrom = "2026-12-26";
  await db.query(
    `insert into public.employees(id,employee_code,full_name,site_id,joining_date)
       values ($1,'EL-01','Synthetic Eligible',$3,'2026-01-01'),
              ($2,'EL-02','Synthetic Fixed',$3,'2026-01-01')`,
    [employee, second, site],
  );
  const eligibility = (action: string, payload: unknown = {}, location = site) =>
    query("select public.salary_eligibility_request($1,$2,$3) as value", [
      location,
      action,
      JSON.stringify(payload),
    ]);
  const payload = { employeeIds: [employee, second], effectiveFrom, eligible: false };
  await role("", "anon");
  await expect(eligibility("list")).rejects.toThrow(/permission denied/);
  await role(manager);
  await expect(eligibility("save", payload)).rejects.toThrow(/Payroll access denied/);
  await role(admin);
  await expect(eligibility("list")).rejects.toThrow(/Payroll access denied/);
  await role(developer);
  await expect(eligibility("save", payload, otherSite)).rejects.toThrow(/location/);
  await expect(eligibility("save", { ...payload, eligible: true })).rejects.toThrow(
    /standard monthly hours/,
  );
  await eligibility("save", payload);
  await eligibility("save", payload);
  expect(await eligibility("history", { employeeId: employee })).toEqual([
    { effectiveFrom, eligible: false },
  ]);
  expect(await eligibility("list", { effectiveFrom })).toMatchObject({
    [employee]: { effectiveFrom, eligible: false },
    [second]: { effectiveFrom, eligible: false },
  });
  expect(await eligibility("list", { effectiveFrom: "2026-12-25" })).toMatchObject({
    [employee]: null,
  });
  await expect(db.query("select * from payroll_private.salary_eligibility")).rejects.toThrow(
    /permission denied/,
  );
  const importRows = (rows: unknown[]) =>
    query("select public.payroll_import_reviewed_rows($1,$2) as value", [
      site,
      JSON.stringify({ mode: "structures", reviewed: true, fingerprint: "9".repeat(64), rows }),
    ]);
  const salary = {
    employeeId: employee,
    code: "EL-01",
    effectiveFrom,
    category: "staff",
    method: "monthly",
    monthlyBasic: "2600000",
    monthlyMinutes: 12480,
    salaryDays: 26,
    standardDailyMinutes: 480,
  };
  expect(await importRows([salary])).toMatchObject([{ status: "saved" }]);
  expect(await eligibility("history", { employeeId: employee })).toEqual([
    { effectiveFrom, eligible: false },
  ]);
  const hourlyImport = { ...salary, employeeId: second, code: "EL-02", overtimeEligible: true };
  expect(await importRows([hourlyImport])).toMatchObject([{ status: "saved" }]);
  expect(await importRows([hourlyImport])).toMatchObject([{ status: "already_saved" }]);
  expect(await eligibility("history", { employeeId: second })).toEqual([
    { effectiveFrom, eligible: true },
  ]);
  await expect(
    eligibility("review_absences", {
      employeeId: employee,
      month: "2026-12-01",
      dates: [effectiveFrom],
      decision: "deduct",
      amount: "500",
      reason: "Synthetic review",
    }),
  ).rejects.toThrow(/confirmed fixed-salary absence/);
  await db.exec("reset role");
  expect(await query("select count(*)::int as value from payroll_private.salary_eligibility")).toBe(
    2,
  );
  expect(
    await query(
      "select count(*)::int as value from payroll_private.audit where action='salary_eligibility_saved'",
    ),
  ).toBe(3);
  expect(
    await query(
      "select policy->>'overtimeThreshold' as value from public.site_policy_versions where site_id=$1 and effective_from=$2",
      [site, effectiveFrom],
    ),
  ).toBe("17:00");
  // Advance the clock only in this isolated database to exercise a closed
  // post-cutover absence on the release date itself.
  await db.exec(`do $test$ begin execute replace(
    pg_get_functiondef('public.salary_eligibility_request(uuid,text,jsonb)'::regprocedure),
    '(now() at time zone ''Asia/Dhaka'')::date','date ''2027-01-01''');
    end $test$;`);
  await db.query(
    `insert into payroll_private.historical_attendance(site_id,employee_id,work_date,regular_minutes,
      additional_minutes,overtime_minutes,attendance_status,reviewed_by)
     values($1,$2,$3,0,0,0,'absent',$4)`,
    [site, employee, effectiveFrom, developer],
  );
  await role(developer);
  const review = {
    employeeId: employee,
    month: "2026-12-01",
    dates: [effectiveFrom, effectiveFrom],
    decision: "deduct",
    amount: "500",
    reason: "Synthetic absence review",
  };
  await eligibility("review_absences", review);
  const evidenceFor = async (subject: string) =>
    (
      await request<{ evidence: PayrollEvidence }>("inputs", {
        employeeId: subject,
        month: review.month,
      })
    ).evidence.days;
  const absentDays = await evidenceFor(employee);
  expect(absentDays.find((day) => day.date === "2026-12-25")).not.toHaveProperty(
    "salaryEligibility",
  );
  expect(absentDays.find((day) => day.date === effectiveFrom)).toMatchObject({
    historical: { status: "absent" },
    fixedAbsenceConfirmed: true,
    absenceDecision: { status: "deduct", amount: "500" },
  });
  await eligibility("review_absences", { ...review, decision: "waive" });
  expect(
    await eligibility("absences", { employeeId: employee, month: review.month }),
  ).toMatchObject([{ date: effectiveFrom, decision: { status: "waive", amount: "0" } }]);
  await db.exec("reset role");
  expect(
    await query("select count(*)::int as value from payroll_private.fixed_absence_decisions"),
  ).toBe(1);
  await db.query(
    "insert into payroll_private.periods(site_id,month,actor) values($1,$2,$3) on conflict do nothing",
    [site, review.month, developer],
  );
  await db.query(
    `insert into payroll_private.liabilities(employee_id,site_id,month,status,input_hash,calculation,net,actor,scope_sites)
    values($1,$2,$3,'approved','eligibility-lock','{}',1,$4,array[$2]::uuid[])`,
    [employee, site, review.month, developer],
  );
  await role(developer);
  await expect(eligibility("review_absences", review)).rejects.toThrow(/locked/);
  await expect(
    eligibility("save", { ...payload, employeeIds: [employee], eligible: true }),
  ).rejects.toThrow(/finalized payroll/);
  await db.exec("reset role");
  await db.query(
    `with batch as (
    insert into public.attendance_batches(client_ref,site_id,mode,event,work_date,submitted_by,latitude,longitude,gps_verified,shift_type)
    values(gen_random_uuid(),$1,'qr','morning_in',$2,$3,0,0,true,'night') returning id
  )
  insert into public.attendance_records(batch_id,employee_id,site_id,work_date,event,recorded_at,recorded_by)
  select id,$4,$1,$2,'morning_in',($2::date+time '20:00') at time zone 'Asia/Dhaka',$3 from batch`,
    [site, effectiveFrom, developer, second],
  );
  await role(developer);
  expect((await evidenceFor(second)).find((day) => day.date === effectiveFrom)).toMatchObject({
    shiftType: "night",
    salaryEligibility: { eligible: true },
    events: { morning_in: expect.any(String) },
  });
  await db.exec("reset role");
  expect(
    await query(
      `select payroll_private.night_shift_schedule('{"nightShift":{"start":"20:00","breakStart":"00:00","breakEnd":"00:00","end":"04:00"}}') as value`,
    ),
  ).toEqual([1200, 1440, 1440, 1680]);
});
