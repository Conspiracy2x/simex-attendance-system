import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, openSync } from "node:fs";
import path from "node:path";
const toolDirectory = process.env.SIMEX_PAYROLL_TOOL_DIR;
if (!toolDirectory || !path.isAbsolute(toolDirectory))
  throw new Error("Set SIMEX_PAYROLL_TOOL_DIR to the absolute test tools directory.");
const root = toolDirectory;
const requireFromTools = createRequire(path.join(root, "package.json"));
const { default: EmbeddedPostgres } = await import(
  pathToFileURL(requireFromTools.resolve("embedded-postgres")).href
);
const secret = randomBytes(40).toString("hex");
const password = randomBytes(24).toString("hex");
const pg = new EmbeddedPostgres({
  databaseDir: mkdtempSync(root + "/db-"),
  autoRehydrateSymlinks: true,
  user: "postgres",
  password,
  port: 55432,
  persistent: false,
  postgresFlags: ["-c", "unix_socket_directories=", "-c", "listen_addresses=127.0.0.1"],
});
const pub = mkToken("anon"),
  service = mkToken("service_role");
let auth, rest, db, gateway, vite;
function mkToken(role) {
  const pack = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head =
    pack({ alg: "HS256", typ: "JWT" }) +
    "." +
    pack({ role, exp: Math.floor(Date.now() / 1000) + 3600 });
  return head + "." + createHmac("sha256", secret).update(head).digest("base64url");
}
const baseAuth = "http://127.0.0.1:55433",
  baseRest = "http://127.0.0.1:55434";
const uri = (user = "postgres") => `postgresql://${user}:${password}@127.0.0.1:55432/postgres`;
function launch(program, args, env, log) {
  const fd = openSync(path.join(root, log), "w", 0o600);
  return spawn(path.join(root, program), args, {
    cwd: root,
    env: { PATH: process.env.PATH, ...env },
    stdio: ["ignore", fd, fd],
  });
}
async function wait(url, child) {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`Process exited before readiness for ${url}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Startup timed out for ${url}`);
}
async function http(base, target, token, body, method = "POST") {
  const response = await fetch(base + target, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, value: JSON.parse(text) };
  } catch {
    return { status: response.status, value: text };
  }
}
function pass(result, type) {
  if (result.status >= 400) throw new Error(type + ": " + JSON.stringify(result).slice(0, 400));
  return result.value;
}
try {
  await pg.initialise();
  await pg.start();
  db = pg.getPgClient();
  await db.connect();
  await db.query(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create role supabase_auth_admin nologin; create role supabase_admin nologin;
    create schema auth;
    grant usage on schema auth to anon,authenticated,service_role;
    create schema storage;
    create table storage.buckets (
      id text primary key,name text not null,public boolean default false,
      file_size_limit bigint,allowed_mime_types text[]
    );
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner_id text,created_at timestamptz default now(),metadata jsonb default '{}');
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select, insert on storage.objects to authenticated;
  `);
  await db.query(
    `create role authenticator noinherit login password '${password}'; grant anon,authenticated,service_role to authenticator;`,
  );
  auth = launch(
    "gotrue",
    [],
    {
      GOTRUE_DB_DRIVER: "postgres",
      GOTRUE_DB_DATABASE_URL: uri() + "?search_path=auth,public",
      GOTRUE_DB_NAMESPACE: "auth",
      GOTRUE_API_HOST: "127.0.0.1",
      PORT: "55433",
      API_EXTERNAL_URL: baseAuth,
      GOTRUE_SITE_URL: "http://127.0.0.1:4173",
      GOTRUE_JWT_SECRET: secret,
      GOTRUE_JWT_AUD: "authenticated",
      GOTRUE_JWT_ADMIN_ROLES: "service_role",
      GOTRUE_JWT_DEFAULT_GROUP_NAME: "authenticated",
      GOTRUE_EXTERNAL_EMAIL_ENABLED: "true",
      GOTRUE_MAILER_AUTOCONFIRM: "true",
    },
    "gotrue.log",
  );
  await wait(baseAuth + "/health", auth);
  const migrations = readdirSync("supabase/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort();
  const cli = process.env.SIMEX_STAGE_SUPABASE_CLI;
  if (cli) {
    const target = "--remote=" + uri() + "?sslmode=disable";
    const cliEnvironment = {
      PATH: process.env.PATH,
      SUPABASE_HOME: mkdtempSync(path.join(root, "cli-")),
      SUPABASE_TELEMETRY_DISABLED: "1",
      SUPABASE_NO_UPDATE_NOTIFIER: "1",
    };
    const push = (args) =>
      spawnSync(cli, ["db", "push", target, "--yes", ...args], {
        encoding: "utf8",
        env: cliEnvironment,
        timeout: 30_000,
      });
    const result = push([]);
    if (result.status !== 0)
      throw new Error("Isolated Supabase CLI apply failed: " + result.stderr);
    const ledger = await db.query(
      "select version from supabase_migrations.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map(({ version }) => version),
      migrations.map((file) => file.split("_")[0]),
    );
    const repeat = push(["--dry-run"]);
    assert.equal(repeat.status, 0);
    assert.match(repeat.stdout + repeat.stderr, /up to date/i);
    console.log("Supabase CLI recorded each migration once; repeat dry-run is current.");
  } else {
    for (const file of migrations) {
      await db.query(readFileSync("supabase/migrations/" + file, "utf8"));
      console.log("Isolated migration applied:", file);
    }
  }
  assert.equal((await db.query("select * from public.system_bootstrap")).rowCount, 0);
  assert.equal(
    (await db.query("select public from storage.buckets where id='attendance-photos'")).rows[0]
      .public,
    false,
  );
  assert.ok(
    (await http(baseAuth, "/signup", pub, { email: "uninvited@example.test", password })).status >=
      400,
  );
  await db.query("insert into public.system_bootstrap(singleton,developer_email) values(true,$1)", [
    "synthetic-developer@example.test",
  ]);
  const identities = {};
  const site = randomUUID(),
    site2 = randomUUID(),
    employee = randomUUID();
  for (const role of ["developer", "manager", "admin"]) {
    const email = `synthetic-${role}@example.test`;
    let user;
    if (role === "developer") {
      user = pass(
        await http(baseAuth, "/admin/users", service, { email, password, email_confirm: true }),
        "create initial synthetic Developer",
      );
    } else {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        identities.developer.id,
      ]);
      const code = (await db.query("select public.create_invitation($1,1) as code", [email]))
        .rows[0].code;
      const signup = pass(
        await http(baseAuth, "/signup", pub, { email, password, data: { invitation_code: code } }),
        "invited signup",
      );
      user = signup.user;
      const account = await db.query("select status from public.account_access where user_id=$1", [
        user.id,
      ]);
      assert.equal(account.rows[0].status, "pending_approval");
      await db.query("select public.manage_account($1,'active',$2,ARRAY['site_office'],$3,'{}')", [
        user.id,
        role,
        role === "manager" ? [site] : [],
      ]);
    }
    const login = pass(
      await http(baseAuth, "/token?grant_type=password", null, { email, password }),
      "password sign-in",
    );
    assert.equal(user.id, login.user.id);
    identities[role] = { id: user.id, token: login.access_token, session: login };
  }
  const manager = identities.manager,
    dev = identities.developer;
  assert.equal(
    (await db.query("select claimed_user_id from public.system_bootstrap")).rows[0].claimed_user_id,
    dev.id,
  );
  console.log("Uninvited signup blocked, initial Developer claimed and invited staff approved.");
  await db.query(
    "insert into public.sites(id,name,code,working_days) values($1,'Synthetic A','S1','{0,1,2,3,4,5,6}'),($2,'Synthetic B','S2','{0,1,2,3,4,5,6}')",
    [site, site2],
  );
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id,joining_date) values($1,'S1-1','Synthetic Staff',$2,'2020-11-30')",
    [employee, site],
  );
  await db.query("update public.sites set latitude=23,longitude=90,policy=$2 where id=$1", [
    site,
    { morningOpen: "00:00", afternoonOpen: "00:00" },
  ]);
  rest = launch(
    "postgrest",
    [],
    {
      PGRST_DB_URI: uri("authenticator"),
      PGRST_DB_SCHEMAS: "public",
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: secret,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: "55434",
    },
    "postgrest.log",
  );
  await wait(baseRest + "/", rest);
  const req = (token, operation, payload = {}, requestedSite = site) =>
    http(baseRest, "/rpc/payroll_request", token, { site: requestedSite, operation, payload });
  assert.equal((await req(pub, "list", { month: "2020-11-01" })).status, 401);
  assert.equal((await req(dev.token.replace(/.$/, "!"), "list")).status, 401);
  assert.equal((await req(manager.token, "list", { month: "2020-11-01" })).status, 403);
  assert.equal((await req(identities.admin.token, "list", { month: "2020-11-01" })).status, 403);
  assert.equal((await http(baseRest, "/rpc/payroll_store", dev.token, {})).status >= 400, true);
  assert.equal((await http(baseRest, "/liabilities", dev.token, undefined, "GET")).status, 404);
  assert.equal(
    (await http(baseRest, "/employees?select=id", pub, undefined, "GET")).status >= 400,
    true,
  );
  assert.equal(
    pass(
      await http(baseRest, "/employees?select=id", manager.token, undefined, "GET"),
      "attendance roster",
    ).length,
    1,
  );
  pass(
    await req(dev.token, "grant", { userId: manager.id, capability: "view", enabled: true }),
    "grant view",
  );
  assert.equal(
    pass(await req(manager.token, "list", { month: "2020-11-01" }), "scoped list").workers.length,
    1,
  );
  assert.equal((await req(manager.token, "list", { month: "2020-11-01" }, site2)).status, 403);
  assert.equal(
    (await req(manager.token, "report", { month: "2020-11-01", kind: "payments" })).status,
    403,
  );
  pass(
    await req(dev.token, "grant", { userId: manager.id, capability: "reports", enabled: true }),
    "grant reports",
  );
  assert.equal(
    (await req(manager.token, "report", { month: "2020-11-01", kind: "payments" })).status,
    200,
  );
  assert.equal(
    (await req(manager.token, "export", { month: "2020-11-01", kind: "payments" })).status,
    403,
  );
  const lid = randomUUID(),
    month = "2020-11-01";
  await db.query("insert into payroll_private.periods(site_id,month,actor) values($1,$2,$3)", [
    site,
    month,
    dev.id,
  ]);
  await db.query(
    "insert into payroll_private.liabilities(id,employee_id,site_id,month,status,input_hash,calculation,net,actor) values($1,$2,$3,$4,'approved','synthetic','{}',10000,$5)",
    [lid, employee, site, month, dev.id],
  );
  const capture = {
    _client_ref: randomUUID(),
    _site_id: site,
    _team_id: null,
    _mode: "qr",
    _event: "morning_in",
    _employee_ids: [employee],
    _lat: 23,
    _lng: 90,
    _accuracy: 5,
    _photo_paths: [],
    _gps_age_s: 0,
  };
  const attendanceRpc = (token, details) =>
    http(baseRest, "/rpc/submit_attendance", token, details);
  for (const invalid of [{ _lat: null }, { _lat: 24 }, { _accuracy: 1000 }, { _gps_age_s: 601 }]) {
    assert.ok((await attendanceRpc(manager.token, { ...capture, ...invalid })).status >= 400);
  }
  const recorded = pass(
    await http(baseRest, "/rpc/submit_attendance", manager.token, capture),
    "QR attendance",
  );
  assert.equal(recorded.recorded, 1);
  const repeated = pass(
    await http(baseRest, "/rpc/submit_attendance", manager.token, capture),
    "QR attendance retry",
  );
  assert.equal(repeated.duplicate, true);
  const today = (await db.query("select (now() at time zone 'Asia/Dhaka')::date::text as date"))
    .rows[0].date;
  const attendance = pass(
    await http(baseRest, "/rpc/attendance_days", manager.token, {
      _from: today,
      _to: today,
      _site_id: site,
      _employee_id: employee,
    }),
    "attendance summary",
  );
  assert.equal(attendance.length, 1);
  const team = randomUUID();
  pass(
    await http(baseRest, "/teams", manager.token, {
      id: team,
      site_id: site,
      name: "Synthetic Team",
    }),
    "site-scoped team creation",
  );
  assert.ok(
    (await http(baseRest, "/teams", manager.token, { site_id: site2, name: "Unassigned" }))
      .status >= 400,
  );
  const blockedEmployee = await http(baseRest, "/employees", manager.token, {
    employee_code: "BLOCKED-CROSS-SITE",
    full_name: "Blocked synthetic employee",
    site_id: site2,
  });
  assert.equal(blockedEmployee.status, 403, "employee creation uses the selected site's RLS");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [manager.id]);
  await db.query("set role authenticated");
  const individualPhoto = site + "/synthetic-individual.webp";
  const teamPhoto = site + "/synthetic-team.jpg";
  try {
    const addObject =
      "insert into storage.objects(bucket_id,name,owner_id,metadata) values('attendance-photos',$1,$2,jsonb_build_object('size',100))";
    await assert.rejects(
      db.query(addObject, [site2 + "/blocked.jpg", manager.id]),
      /row-level security/,
    );
    for (const photo of [individualPhoto, teamPhoto])
      await db.query(addObject, [photo, manager.id]);
    assert.equal((await db.query("select name from storage.objects")).rowCount, 2);
  } finally {
    await db.query("reset role");
  }
  for (const [mode, event, photo] of [
    ["individual", "morning_out", individualPhoto],
    ["team", "afternoon_in", teamPhoto],
  ]) {
    const submitted = pass(
      await attendanceRpc(manager.token, {
        ...capture,
        _client_ref: randomUUID(),
        _team_id: mode === "team" ? team : null,
        _mode: mode,
        _event: event,
        _photo_paths: [photo],
      }),
      mode + " photo attendance",
    );
    assert.equal(submitted.recorded, 1);
  }
  assert.equal((await db.query("select storage_path from public.attendance_photos")).rowCount, 2);
  console.log(
    "GPS rejection, scoped team writes, photo metadata RLS and individual/team receipt checks passed.",
  );
  const installment = {
    liabilityId: lid,
    id: randomUUID(),
    amount: "10000",
    paidOn: "2020-11-30",
    method: "cash",
    reference: "isolation-sample",
  };
  assert.match(
    (await req(dev.token, "payment", { ...installment, amount: "6000" })).value.message,
    /full outstanding/,
  );
  assert.match(
    (await req(dev.token, "reverse_payment", { liabilityId: lid })).value.message,
    /retired/,
  );
  const replay = await Promise.all([
    req(dev.token, "payment", installment),
    req(dev.token, "payment", installment),
  ]);
  assert.equal(
    replay.every((x) => x.status === 200),
    true,
  );
  assert.equal(replay.filter((x) => x.value.duplicate).length, 1);
  const parallel = await Promise.all(
    [1, 2].map((i) =>
      req(dev.token, "payment", {
        ...installment,
        id: randomUUID(),
        amount: "4000",
        reference: "parallel-" + i,
      }),
    ),
  );
  assert.equal(parallel.filter((x) => x.status === 200).length, 0);
  const paid = await db.query("select paid,status from payroll_private.liabilities where id=$1", [
    lid,
  ]);
  assert.deepEqual(paid.rows[0], { paid: "10000", status: "paid" });
  const pmt = pass(await req(dev.token, "report", { month, kind: "payments" }), "payment report");
  assert.equal(pmt.length, 1);
  const advanceId = randomUUID(),
    later = "2020-12-01";
  pass(
    await req(dev.token, "advance", {
      employeeId: employee,
      id: advanceId,
      issuedOn: "2020-11-30",
      amount: "2500",
      reason: "Synthetic advance",
    }),
    "advance",
  );
  const pending = pass(
    await req(dev.token, "inputs", { employeeId: employee, month: later }),
    "read payroll inputs",
  );
  const store = {
    site,
    worker: employee,
    period: later,
    fingerprint: pending.fingerprint,
    result: { net: "0", issues: ["Synthetic draft needs configured policy"] },
    approve: false,
    expected_revision: null,
    actor: dev.id,
  };
  assert.equal((await http(baseRest, "/rpc/payroll_store", dev.token, store)).status, 403);
  const runs = await Promise.all(
    [1, 2].map(() => http(baseRest, "/rpc/payroll_store", service, store)),
  );
  assert.equal(
    runs.every((result) => result.status === 200),
    true,
  );
  assert.deepEqual(runs[0].value, runs[1].value);
  const counts = await db.query(
    "select count(*)::int rows from payroll_private.liabilities where employee_id=$1 and month=$2",
    [employee, later],
  );
  assert.equal(counts.rows[0].rows, 1);
  const deductions = await Promise.all(
    [1, 2].map(() =>
      req(dev.token, "repayment", {
        employeeId: employee,
        id: randomUUID(),
        advanceId,
        month: later,
        amount: "1500",
      }),
    ),
  );
  assert.equal(deductions.filter((x) => x.status === 200).length, 1);
  await db.query("update public.account_access set status='suspended' where user_id=$1", [
    manager.id,
  ]);
  assert.equal((await req(manager.token, "list", { month })).status, 403);
  const historyMonth = "2021-04-01";
  const historyPayload = {
    p_site: site,
    p_month: historyMonth,
    p_rows: [
      {
        employeeId: employee,
        date: "2021-04-04",
        regularMinutes: 480,
        additionalMinutes: 30,
        overtimeMinutes: 60,
        status: "present",
        reference: "123456",
      },
    ],
  };
  const history = (token, action, overrides = {}) =>
    http(baseRest, "/rpc/historical_attendance_request", token, {
      ...historyPayload,
      p_action: action,
      ...overrides,
    });
  assert.equal((await history(pub, "saved")).status, 401);
  assert.equal((await history(identities.admin.token, "roster")).status, 403);
  assert.equal(
    (await history(dev.token, "check", { p_site: site2 })).value[0],
    "The employee was outside this site or had not joined on that date.",
  );
  assert.deepEqual(pass(await history(dev.token, "check"), "check historical attendance"), [null]);
  assert.deepEqual(pass(await history(dev.token, "saved"), "check does not save attendance"), []);
  const historyWrites = await Promise.all([history(dev.token, "save"), history(dev.token, "save")]);
  assert.equal(historyWrites.filter(({ status }) => status === 200).length, 1);
  assert.deepEqual(
    pass(await history(dev.token, "saved"), "saved history and comparison amount").map(
      ({ days, reference }) => ({ days, reference }),
    ),
    [{ days: 1, reference: "123456" }],
  );
  assert.equal(
    (await history(dev.token, "check")).value[0],
    "Historical attendance already exists on this date.",
  );
  const closedHistory = await history(dev.token, "save", {
    p_month: "2020-11-01",
    p_rows: [{ ...historyPayload.p_rows[0], date: "2020-11-30" }],
  });
  assert.match(closedHistory.value.message, /Payroll is already approved or paid/);
  const historicalInputs = pass(
    await req(dev.token, "inputs", { employeeId: employee, month: historyMonth }),
    "historical payroll evidence",
  );
  const historicalDay = historicalInputs.evidence.days.find(({ date }) => date === "2021-04-04");
  assert.equal(historicalDay.historical.overtimeMinutes, 60);
  assert.equal(historicalDay.historical.overtimeReviewed, false);
  assert.deepEqual(historicalDay.events, {});
  assert.equal(
    (
      await db.query(
        "select id from payroll_private.liabilities where employee_id=$1 and month=$2",
        [employee, historyMonth],
      )
    ).rowCount,
    0,
  );
  console.log(
    "Historical attendance access, completed month, duplicate concurrency, read-only checks, closed payroll and payroll evidence passed.",
  );
  const lifecycle = (token, action, ids, expectedSite = site, confirmed = false) =>
    http(baseRest, "/rpc/manage_site_employees", token, {
      p_site: expectedSite,
      p_employee_ids: ids,
      p_action: action,
      p_confirmed: confirmed,
    });
  const testWorkers = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id) select id,concat('LIFE-',n),'Synthetic Lifecycle',case when n=4 then $3::uuid else $2::uuid end from unnest($1::uuid[]) with ordinality w(id,n)",
    [testWorkers, site, site2],
  );
  await db.query("update public.account_access set status='active' where user_id=$1", [manager.id]);
  assert.equal((await lifecycle(pub, "archive", [testWorkers[0]])).status, 401);
  assert.equal((await lifecycle(manager.token, "archive", [testWorkers[0]])).status, 403);
  assert.equal(
    (await lifecycle(manager.token, "delete", [testWorkers[0]], site, true)).status,
    403,
  );
  assert.equal((await lifecycle(manager.token, "activate", [testWorkers[3]], site2)).status, 403);
  assert.equal(
    (
      await http(
        baseRest,
        "/employees?id=eq." + testWorkers[0],
        manager.token,
        { status: "archived" },
        "PATCH",
      )
    ).status,
    403,
  );
  assert.ok(
    (await http(baseRest, "/employees?id=eq." + testWorkers[0], dev.token, undefined, "DELETE"))
      .status >= 400,
  );
  assert.equal(
    pass(await lifecycle(manager.token, "deactivate", [testWorkers[0]]), "scoped deactivate")[0]
      .outcome,
    "inactive",
  );
  assert.equal(
    pass(await lifecycle(manager.token, "activate", [testWorkers[0]]), "scoped activate")[0]
      .outcome,
    "active",
  );
  assert.equal((await lifecycle(dev.token, "delete", [testWorkers[0]])).status, 400);
  const preserved = async () =>
    (
      await db.query(
        `
    select
      (select jsonb_agg(to_jsonb(l) order by l.id) from payroll_private.liabilities l where l.employee_id=$1) payroll,
      (select jsonb_agg(to_jsonb(a) order by a.id) from public.attendance_records a where a.employee_id=$1) attendance,
      (select jsonb_agg(to_jsonb(h) order by h.id) from payroll_private.historical_attendance h where h.employee_id=$1) history,
      (select jsonb_agg(to_jsonb(p) order by p.id) from payroll_private.payments p join payroll_private.liabilities l on l.id=p.liability_id where l.employee_id=$1) payments,
      (select jsonb_agg(to_jsonb(o) order by o.id) from public.overtime_approvals o where o.employee_id=$1) overtime
  `,
        [employee],
      )
    ).rows[0];
  const beforeArchive = await preserved();
  const checkMixed = pass(
    await lifecycle(dev.token, "review_delete", [testWorkers[0], employee]),
    "review mixed deletion",
  );
  assert.equal(checkMixed.find((item) => item.employee_id === testWorkers[0]).outcome, "eligible");
  assert.match(
    checkMixed.find((item) => item.employee_id === employee).message,
    /finalized or imported payroll/,
  );
  const limitedReview = pass(
    await lifecycle(identities.admin.token, "review_delete", [employee]),
    "archive guidance without payroll grants",
  );
  assert.equal(limitedReview[0].outcome, "blocked");
  assert.match(limitedReview[0].message, /protected records/);
  assert.doesNotMatch(limitedReview[0].message, /payroll|salary/);
  const bulkArchive = pass(
    await lifecycle(dev.token, "archive", [testWorkers[0], employee]),
    "bulk archive",
  );
  assert.ok(bulkArchive.every((item) => item.outcome === "archived"));
  assert.deepEqual(await preserved(), beforeArchive);
  const archivedInputs = pass(
    await req(dev.token, "inputs", { employeeId: employee, month: historyMonth }),
    "archived historical payroll inputs",
  );
  assert.equal(archivedInputs.fingerprint, historicalInputs.fingerprint);
  const archivedRoster = pass(
    await req(dev.token, "list", { month: historyMonth }),
    "archived historical payroll roster",
  );
  assert.ok(archivedRoster.workers.some(({ id }) => id === employee));
  assert.equal(
    pass(await lifecycle(manager.token, "activate", [employee]), "manager restoration refused")[0]
      .outcome,
    "blocked",
  );
  assert.equal(
    (await attendanceRpc(dev.token, { ...capture, _client_ref: randomUUID() })).status,
    400,
  );
  const restored = pass(
    await lifecycle(dev.token, "activate", [testWorkers[0], employee]),
    "bulk restore",
  );
  assert.ok(restored.every((item) => item.outcome === "active"));
  assert.deepEqual(await preserved(), beforeArchive);
  const singleDelete = pass(
    await lifecycle(dev.token, "delete", [testWorkers[0]], site, true),
    "delete one unused employee",
  );
  assert.equal(singleDelete[0].outcome, "deleted");
  const bulkDelete = pass(
    await lifecycle(
      dev.token,
      "delete",
      [testWorkers[1], testWorkers[2], employee, testWorkers[3]],
      site,
      true,
    ),
    "bulk delete with protected records",
  );
  assert.equal(bulkDelete.filter(({ outcome }) => outcome === "deleted").length, 2);
  assert.equal(bulkDelete.filter(({ outcome }) => outcome === "blocked").length, 2);
  assert.equal(
    (
      await db.query(
        "select count(*)::int as count from public.audit_logs where action='employees_delete' and actor_id=$1 and subject_id=any($2)",
        [dev.id, testWorkers],
      )
    ).rows[0].count,
    3,
  );
  assert.deepEqual(await preserved(), beforeArchive);
  await db.query("update public.account_access set status='suspended' where user_id=$1", [
    manager.id,
  ]);
  console.log(
    "Employee lifecycle permissions, dependency checks, deletion audit, bulk activation, and history preservation passed.",
  );
  const manualPayload = {
    p_site: site,
    p_month: historyMonth,
    p_action: "manual_save",
    p_rows: [
      {
        employeeId: employee,
        date: "2021-04-05",
        regularMinutes: 480,
        additionalMinutes: 0,
        overtimeMinutes: 0,
        status: "present",
        punches: { mi: 420, mo: 720, ai: 840, fo: 1020 },
        remarks: "Synthetic manual register",
      },
    ],
  };
  const manualRpc = (token, overrides = {}) =>
    http(baseRest, "/rpc/historical_attendance_request", token, { ...manualPayload, ...overrides });
  assert.equal((await manualRpc(pub)).status, 401);
  assert.equal((await manualRpc(manager.token)).status, 403);
  assert.deepEqual(
    pass(await manualRpc(identities.admin.token, { p_action: "manual_check" }), "manual check"),
    [null],
  );
  const liveBefore = (await db.query("select count(*) from public.attendance_records")).rows[0]
    .count;
  assert.deepEqual(pass(await manualRpc(identities.admin.token), "site admin manual entry"), {
    saved: 1,
  });
  assert.equal((await manualRpc(identities.admin.token)).status, 400);
  assert.equal(
    (await db.query("select count(*) from public.attendance_records")).rows[0].count,
    liveBefore,
  );
  const reportDays = pass(
    await http(baseRest, "/rpc/reviewed_attendance_days", dev.token, {
      p_site: site,
      p_from: "2021-04-04",
      p_to: "2021-04-05",
    }),
    "reviewed attendance report",
  );
  assert.deepEqual(
    reportDays.map(({ source }) => source),
    ["excel", "manual"],
  );
  const combined = pass(
    await req(dev.token, "inputs", { employeeId: employee, month: historyMonth }),
    "manual payroll inputs",
  );
  assert.equal(
    combined.evidence.days.find(({ date }) => date === "2021-04-05").historical.punches.mi,
    420,
  );
  const manualWorker = randomUUID();
  await db.query(
    "insert into public.employees(id,employee_code,full_name,site_id,joining_date) values ($1,'GPS-MANUAL','Manual GPS fixture',$2,(now() at time zone 'Asia/Dhaka')::date)",
    [manualWorker, site],
  );
  const now = new Date();
  const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Dhaka" }).format(now);
  const currentSite = (
    await db.query("select latitude,longitude from public.sites where id=$1", [site])
  ).rows[0];
  const location = { ...currentSite, accuracy: 10, takenAt: now.valueOf() };
  const currentBody = {
    p_site: site,
    p_month: localDate.slice(0, 7) + "-01",
    p_action: "manual_check",
    p_rows: [
      {
        employeeId: manualWorker,
        date: localDate,
        status: "present",
        remarks: "Reviewed current shifts",
        regularMinutes: 0,
        additionalMinutes: 2,
        overtimeMinutes: 0,
        punches: { mi: 0, mo: 2, ai: null, fo: null, oi: null, oo: null },
      },
    ],
  };
  const todayManual = (token, payload) =>
    http(baseRest, "/rpc/historical_attendance_request", token, payload);
  assert.match(
    (await todayManual(dev.token, currentBody)).value.message,
    /recent, accurate location/,
  );
  currentBody.p_rows[0].location = { ...location, latitude: location.latitude + 1 };
  assert.match((await todayManual(dev.token, currentBody)).value.message, /outside the site/);
  currentBody.p_rows[0].location = { ...location, takenAt: now.valueOf() - 601000 };
  assert.match(
    (await todayManual(dev.token, currentBody)).value.message,
    /recent, accurate location/,
  );
  currentBody.p_rows[0].location = location;
  assert.equal((await todayManual(manager.token, currentBody)).status, 403);
  const classified = await db.query(
    "select payroll_private.manual_work_minutes($1,'{}') as result",
    [JSON.stringify({ mi: 390, mo: 720, ai: 840, fo: 1020, oi: 1050, oo: 1110 })],
  );
  assert.deepEqual(classified.rows[0].result, [480, 30, 60]);
  if (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now) > "00:02"
  ) {
    assert.deepEqual(
      pass(await todayManual(dev.token, currentBody), "GPS-verified current day review"),
      [null],
    );
    assert.deepEqual(
      pass(
        await todayManual(dev.token, { ...currentBody, p_action: "manual_save" }),
        "GPS-verified manual write",
      ),
      { saved: 1 },
    );
    const saved = await db.query(
      "select detail->'gps'->>'verified' as verified from payroll_private.audit where action='manual_attendance_recorded' order by created_at desc limit 1",
    );
    assert.equal(saved.rows[0].verified, "true");
  }
  const salaryInput = { p_actor: dev.id, p_site: site, p_worker: employee, p_date: "2021-04-05" };
  assert.equal(
    (await http(baseRest, "/rpc/manual_salary_inputs", dev.token, salaryInput)).status,
    403,
  );
  assert.equal(
    (
      await http(baseRest, "/rpc/manual_salary_inputs", service, {
        ...salaryInput,
        p_actor: identities.admin.id,
      })
    ).status,
    403,
  );
  pass(
    await http(baseRest, "/rpc/manual_salary_inputs", service, salaryInput),
    "verified server-only salary input",
  );
  const importMonth = "2021-06-01";
  pass(
    await req(dev.token, "import", {
      mode: "historical",
      month: importMonth,
      reviewed: true,
      fingerprint: "a".repeat(64),
      rows: [{ employeeId: employee, code: "S1-1", gross: "300100", net: "250123" }],
    }),
    "archived salary import",
  );
  const historicalTotal = (token) =>
    http(baseRest, "/rpc/historical_salary_totals", token, { p_site: site, p_month: importMonth });
  assert.equal((await historicalTotal(identities.admin.token)).status, 403);
  assert.deepEqual(pass(await historicalTotal(dev.token), "historical salary totals"), {
    employees: 1,
    net: "250123",
    gross: "300100",
    grossKnown: 1,
  });
  console.log(
    "Manual attendance permissions, duplicate protection, evidence, exports and historical salary totals passed.",
  );
  if (process.env.SIMEX_STAGE_BROWSER === "1") {
    await db.query(
      `insert into payroll_private.policies(
        site_id,effective_from,pay_leave,pay_holidays,pay_additional,overtime_basis,
        approval_required,overtime_bps,actor,confirmed_by,confirmed_at
      ) values($1,'2022-03-01',false,false,false,'attendance_policy',true,15000,$2,$2,now())`,
      [site, dev.id],
    );
    const endpoint = "http://127.0.0.1:55435";
    gateway = createServer(async (incoming, outgoing) => {
      const allow = {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,HEAD,OPTIONS",
        "access-control-allow-headers": "*",
        "access-control-expose-headers": "content-range,content-type",
      };
      if (incoming.method === "OPTIONS") {
        outgoing.writeHead(204, allow).end();
        return;
      }
      try {
        const pathname = incoming.url ?? "/";
        const isAuth = pathname.startsWith("/auth/v1");
        const target = (isAuth ? baseAuth : baseRest) + pathname.replace(/^\/(auth|rest)\/v1/, "");
        const requestHeaders = { ...incoming.headers };
        for (const key of ["host", "connection", "content-length", "accept-encoding"])
          delete requestHeaders[key];
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const response = await fetch(target, {
          method: incoming.method,
          headers: requestHeaders,
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        outgoing.writeHead(response.status, {
          ...allow,
          "content-type": response.headers.get("content-type") ?? "application/json",
          ...(response.headers.has("content-range")
            ? { "content-range": response.headers.get("content-range") }
            : {}),
        });
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        outgoing.writeHead(502, allow).end();
      }
    });
    await new Promise((resolve) => gateway.listen(55435, "127.0.0.1", resolve));
    const fd = openSync(root + "/vite.log", "w", 0o600);
    vite = spawn(
      "./node_modules/.bin/vite",
      ["dev", "--host", "127.0.0.1", "--port", "4173", "--strictPort"],
      {
        env: {
          ...process.env,
          VITE_SUPABASE_URL: endpoint,
          SUPABASE_URL: endpoint,
          VITE_SUPABASE_PUBLISHABLE_KEY: pub,
          SUPABASE_PUBLISHABLE_KEY: pub,
          SUPABASE_SERVICE_ROLE_KEY: service,
        },
        stdio: ["ignore", fd, fd],
      },
    );
    await wait("http://127.0.0.1:4173/", vite);
    const python = spawn("python", ["scripts/payroll-staging-browser.py"], {
      env: {
        ...process.env,
        SIMEX_STAGE_BROWSER_SESSION: JSON.stringify(dev.session),
        SIMEX_STAGE_RESTRICTED_SESSION: JSON.stringify(identities.admin.session),
      },
      stdio: "inherit",
    });
    const status = await new Promise((resolve, reject) => {
      python.once("error", reject);
      python.once("exit", resolve);
    });
    assert.equal(status, 0, "live browser check");
  }
  await db.query(
    `insert into public.employees(employee_code,full_name,site_id,joining_date)
    select 'STAGE-BULK-'||n,'Synthetic scale fixture',$1,'2020-11-25' from generate_series(1,1200) n`,
    [site],
  );
  let cursor = null,
    count = 0;
  const rosterStarted = performance.now();
  for (;;) {
    const batch = pass(
      await req(dev.token, "bulk_roster", { month, search: "STAGE-BULK-", after: cursor }),
      "bulk roster",
    );
    count += batch.length;
    if (batch.length < 100) break;
    cursor = batch.at(-1).id;
  }
  assert.equal(count, 1200);
  console.log(
    `Filtered roster returned ${count} staff over the isolated REST API in ${Math.round(performance.now() - rosterStarted)} ms.`,
  );
  console.log(
    "Supabase Auth password sign-in, JWT verification, anon and role denials, QR attendance and RLS payroll REST grants, export gates, revoked access, concurrent draft generation, payment replay, overpayment, and advance deductions passed.",
  );
} finally {
  vite?.kill();
  gateway?.close();
  rest?.kill();
  auth?.kill();
  if (db) await db.end().catch(() => {});
  await pg.stop().catch(() => {});
}
