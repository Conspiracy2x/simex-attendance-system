# SIMEX Attendance standalone deployment

This is a fresh deployment to **SIMEX Attendance System** (`cqbxzaglyayavlyjekny`). Lovable Cloud `xkahgaibcogyboqpxgdi` continues to host the separate demo backend. The owner excluded all demo records, accounts, files and history from the launch. There is no export, restore, transfer or source write step. SIMEX CRM is outside this workflow.

The standalone target was inspected read-only on December 9, 2026. It had zero public tables, Auth users and Storage buckets, no application migration history and no `payroll_private` schema. Recheck that state immediately before deployment. Any unexpected data, schema or history stops installation for review.

On December 9, 2026, the owner approved initialization. A read-only hosted preflight confirmed the empty state, platform dependencies and the two pending files against the Supabase migration ledger. Both files were applied through Supabase's migration API. Its two generated timestamps (`20261209164147` and `20261209164244`) were aligned to the filenames in one guarded ledger transaction after schema verification. The full recorded SQL was retained. The two canonical ledger versions are `20261208101327` and `20261209103245`.

The project was on Supabase Free at initialization. Supabase Free has no automatic daily backups. The verified empty application state is reproducible from Git and the isolated rehearsal. Once operational records are added, arrange manual logical exports or enabled managed backups and a separate backup of Storage files. See [Supabase database backups](https://supabase.com/docs/guides/platform/backups).

## 1. Production database after owner approval

1. Before a fresh installation, use an authorized connection and verify the target reference and expected empty state. Inventory public relations, app-created schemas and custom roles, functions, and ledger entries. Confirm `auth.users`, `storage.buckets` and `storage.objects` contain zero rows. Verify any managed Postgres extensions, Auth and Storage infrastructure are present and Supabase Data API exposes `public` (and standard `graphql_public` if enabled). Keep `payroll_private` unexposed. Verify availability of the host's backup/restore facilities as part of ordinary production operations. For this initialized project, verify the canonical ledger instead of reapplying the baseline.
2. With Supabase CLI 3.5 or its documented equivalent, run `supabase migration list --remote` and `supabase db push --remote --dry-run` after verifying the linked reference. An explicitly checked `--remote=<ref|branch|url>` is also supported. The version-controlled Supabase migrations are:

   | Version | Contents |
   | --- | --- |
   | `20261208101327_simex_standalone_baseline.sql` | Four original Drizzle migrations in journal order. Timestamp is the final Drizzle journal entry in UTC. Preserves app tables, constraints, policies, privileges, RPCs and Auth triggers. Adds a fresh-target guard, strips managed default app-table privileges before reapplying explicit grants, omits the old initial Developer seed, and creates the private attendance bucket. |
   | `20261209103245_site_office_payroll.sql` | Salary revisions, policies, advances, immutable payroll snapshots, payments, project allocations, imports, reporting functions, site-scoped permissions and audit. |
   | `20261210121000_historical_attendance.sql` | Adds private reviewed attendance durations, comparison-only salary totals, the import RPC and historical payroll inputs. Apply after the existing payroll migration. |
   | `20261210153000_employee_lifecycle.sql` | Adds archived employee status, authorized and audited employee actions, protected-record checks, and attendance enforcement during concurrent roster changes. Apply after historical attendance. |
   | `20261210170000_reviewed_attendance_workflow.sql` | Adds authorized past-date manual attendance, Excel shift times, source-aware attendance reporting and historical salary totals. Apply after employee lifecycle. |
   | `20261210182000_manual_attendance_payroll_finish.sql` | Adds GPS-checked same-day manual entry, shift and overtime classification and a server-only salary preview. Retires obsolete financial writes while preserving rows and snapshots. Apply after the reviewed-attendance migration. |
   | `20261210190000_head_office.sql` | Adds department scope and the non-geographic Head Office location. Shares employees, transfers, reviewed attendance, payroll and audit history. Apply after the manual attendance and payroll migration. |

3. After the hosted migration has explicit approval, use the reviewed `supabase db push --remote` to apply pending versions in order. Use the CLI ledger and leave seeding disabled. Apply the archived Drizzle files only through their standalone baseline snapshot. Avoid running Drizzle migrations separately, marking entries applied ahead of DDL, or running a reset. If apply fails, inspect the recorded versions and database state and resolve with a reviewed forward correction. Keep the original Drizzle files and journal in Git as the historical reference.
4. Compare the hosted schema and ACLs with the isolated installation. Check that the CLI recorded each applied version once, app tables enforce RLS, approved Auth triggers exist on `auth.users`, and site-scoped photo upload and signed reads use the private `attendance-photos` bucket (WebP/JPEG, 2 MiB). Keep payroll private with explicit RPC grants. Verify zero demo rows and no preconfirmed payroll or overtime policies. Generate target database types for comparison with existing generated types, preserving their generation workflow.

## 2. Native Supabase Auth and first Developer

1. In Supabase Auth, enable email/password and email confirmations, and restrict URL settings to the approved Attendance HTTPS origin plus the exact controlled preview origins needed for testing. For the application the signup/confirmation redirect is the origin, and recovery uses `/reset-password`. Set custom SMTP and verify sender DNS, templates and rate limits before allowing staff signup. Keep public signup temporarily disabled at first. Review production Auth configuration in the dashboard because `supabase/config.toml` describes local defaults and does not apply dashboard settings.
2. Identify and verify the first Developer's email out of band. With public signup disabled and while logged into the authenticated Supabase operator console, confirm that the following results are empty before arming the bootstrap. Use the actual verified email privately in the SQL Editor and keep it out of committed SQL.

   ```sql
   select count(*) from auth.users;
   select singleton, claimed_at from public.system_bootstrap;

   insert into public.system_bootstrap (singleton, developer_email)
   values (true, lower(trim('<verified-owner-email>')));
   ```

3. Immediately create the matching auth user using **Authentication → Users → Add user → Create new user** or the Supabase Admin API with the verified email and a strong unique credential supplied through a secure channel. Confirm the email administratively only after verifying ownership. This runs the existing Auth trigger and creates the profile, active account and Developer role. Use the normal email/password login, then test recovery once SMTP is configured. Verify the one-time bootstrap row points to the approved Auth UUID, the role is `developer`, and the audit entry exists. Leave the claimed row in place. Enable signups only after the bootstrap succeeds.
4. Register other staff with an in-app invitation for their exact email and the code. Email confirmation moves the user to pending approval. A Developer must approve the account and grant roles, modules and sites. The application uses Supabase email/password sign-in in both standalone deployments and Lovable previews.

## 3. Vercel build and environment

Import the Attendance repository using the TanStack Start framework preset, repository root, and Node.js 22 or later. `vercel.json` specifies `bun install --frozen-lockfile` and `npm run build:vercel`, which validates browser/runtime settings and builds with `NITRO_PRESET=vercel`. Leave the Vercel Output Directory override empty so Nitro's Build Output API output is detected. Keep any rehearsal inside a protected Preview on a separate Supabase instance or local stack with synthetic data. Use the primary repository and its reviewed pull-request process for an approved production release.

| Setting | Standalone value or origin |
| --- | --- |
| `VITE_SUPABASE_URL` and `SUPABASE_URL` | Both `https://cqbxzaglyayavlyjekny.supabase.co` in Production. |
| `VITE_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_PUBLISHABLE_KEY` | The same destination `sb_publishable_…` key. |
| `SUPABASE_SERVICE_ROLE_KEY` | Destination service role or compatible Supabase secret key. Server-only Vercel sensitive setting. The trusted server calls service-only payroll operations. |
| `GEOAPIFY_API_KEY` | Server-only Geoapify project key for site-place search. Enable Bangladesh coverage and verify your plan's terms and quota. |
| SMTP, database and migration connection | Provider dashboards or the migration operator's private environment. Keep credentials out of client-prefixed settings, logs and Git. |

The site location search is a protected server function for active Developers and Admins. Geoapify returns a Bangladesh-biased list that the site map can focus on. Existing Leaflet drawing and GPS/geofencing remain in place. Current GPS and manual coordinates remain available if the optional search credential is absent or the provider is unavailable. See [Geoapify Geocoding API](https://apidocs.geoapify.com/docs/geocoding/forward-geocoding/), [Supabase Auth SMTP](https://supabase.com/docs/guides/auth/auth-smtp), and [Vercel TanStack Start](https://vercel.com/docs/frameworks/full-stack/tanstack-start).

## 4. Acceptance and rollout

- In isolation, apply the Supabase migrations in order. Exercise first Developer bootstrap, invitation creation and reuse rejection, email verification, admin approval, password resets, role and site restrictions and authenticated server functions.
- Verify site circle and polygon boundaries, GPS freshness, accuracy and rejection outside the site, team and employee management, Excel import and error handling, attendance by individual/team/QR, shift switching, hours/overtime, corrections, offline queue sync, and authenticated photo upload and denial across site boundaries. Use synthetic data in isolation.
- Verify salary structures, Excel imports, consolidated monthly calculation, expenses by project, adjustments, outstanding advances, approvals, refunds or reversals when supported, partial payments and reports. Keep payroll/overtime policy drafts until management confirms them. See [payroll backend and staging checks](payroll-backend.md).
- Confirm mobile and desktop workflows, run build, tests, typecheck and relevant lint, and inspect the client bundle for the expected project URL and absence of server-only keys. Verify real Auth SMTP, real Storage and Geoapify, and show a clean Vercel deployment before live approval. Production smoke can read configuration and use the real verified Developer account. Keep synthetic employees, attendance and salary records out of production.
- Take a separate live-switch approval. Point the approved domain at Vercel only after backend deployment and verification, then confirm the app uses the expected project from browser and server. Direct users to register fresh when appropriate. Keep existing Lovable Cloud and the previous routing available.

## Rollback

Before new production writes, restore previous frontend/domain routing or leave the new app unpublished. Preserve managed project and migration ledger. After new writes, suspend affected operations and preserve all newly created records/files. Fix forward on the standalone project or obtain approval for a safe reconciliation plan before switching routing again. Keep the previous demo backend intact and do not attempt a blind merge. Avoid resets, table drops, or a rollback that discards new attendance or payroll entries.

### Manual Attendance permissions

Apply `20261213163000_manual_attendance_permissions.sql` after all earlier migrations, including `20261213113000` and `20261213130000`. The migration creates an empty location-scoped grant table and updates the existing manual RPCs. Grant Admin and Manager access from Developer → Accounts → Work location permissions → Manual Attendance. Deploy the paired frontend after verifying the migration. Live GPS and the Site Office Excel import permission continue to use their existing rules.

### Monthly register and Staff Type

Apply `20261213173000_monthly_register_staff_type.sql` after Manual Attendance migration `20261213163000` and before the paired frontend. Staff Type is nullable and independent of Designation. The monthly register reads saved earnings through view-scoped authorization. The existing Salary Excel RPC continues to enforce report and export permissions separately.
