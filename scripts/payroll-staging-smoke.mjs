import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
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
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,owner_id text,created_at timestamptz default now(),metadata jsonb default '{}');
    alter table storage.objects enable row level security;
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
  const identities = {};
  for (const role of ["developer", "manager", "admin"]) {
    const email = `synthetic-${role}@example.test`;
    const user = pass(
      await http(baseAuth, "/admin/users", service, { email, password, email_confirm: true }),
      "create synthetic user",
    );
    const login = pass(
      await http(baseAuth, "/token?grant_type=password", null, { email, password }),
      "password sign-in",
    );
    assert.equal(user.id, login.user.id);
    identities[role] = { id: user.id, token: login.access_token, session: login };
  }
  for (const dir of ["drizzle/migrations", "supabase/migrations"])
    for (const file of readdirSync(dir)
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      await db.query(readFileSync(dir + "/" + file, "utf8"));
      console.log("Isolated migration applied:", file);
    }
  const site = randomUUID(),
    site2 = randomUUID(),
    employee = randomUUID(),
    manager = identities.manager,
    dev = identities.developer;
  for (const [role, identity] of Object.entries(identities)) {
    await db.query(
      "insert into public.account_access(user_id,status,modules,site_ids) values($1,'active','{site_office}',$2)",
      [identity.id, role === "manager" ? [site] : []],
    );
    await db.query("insert into public.user_roles(user_id,role) values($1,$2)", [
      identity.id,
      role,
    ]);
  }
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
    { morningOpen: "00:00" },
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
  const installment = {
    liabilityId: lid,
    id: randomUUID(),
    amount: "6000",
    paidOn: "2020-11-30",
    method: "cash",
    reference: "isolation-sample",
  };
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
  assert.equal(parallel.filter((x) => x.status === 200).length, 1);
  const paid = await db.query("select paid,status from payroll_private.liabilities where id=$1", [
    lid,
  ]);
  assert.deepEqual(paid.rows[0], { paid: "10000", status: "paid" });
  const pmt = pass(await req(dev.token, "report", { month, kind: "payments" }), "payment report");
  assert.equal(pmt.length, 2);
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
  if (process.env.SIMEX_STAGE_BROWSER === "1") {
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
      env: { ...process.env, SIMEX_STAGE_BROWSER_SESSION: JSON.stringify(dev.session) },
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
