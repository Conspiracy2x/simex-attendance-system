# SIMEX Attendance System

i will create a new app here called SIMEX Attendance System, so just create the project and change the name to that

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/3ebc68ce-3bd6-4f5a-bf8a-d1073bee4ea6).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Signing in

Sign in with your SIMEX email address and password. New accounts require an invitation, email verification and Developer approval. Use **Forgot password?** on the sign-in page to recover access. The same Supabase email/password flow works in local, Vercel and Lovable environments.

## Import Site Office employees

Open **Site Office → Employees → Import** and download the Excel template. Fill the **Employees** sheet and keep its header row. Employee ID and Name are required. Use text-format cells for IDs and mobile numbers with leading zeroes. Choose an employment type from the dropdown. The import also accepts common aliases with any capitalization and defaults a blank type to Daily Worker.

Use the preview filters to find invalid records and select **Edit** to correct a row. Existing employees and any remaining invalid records are skipped. Team names match regardless of capitalization or repeated spaces. Leave Team blank or enter `Unassigned` to import a worker without a team. Review and confirm the list of missing teams before importing. Team creation and employee records use your existing site permissions. The import reports any failed batches, and already imported employee IDs are skipped on a retry.

## Site Office payroll

After the payroll migration is approved and deployed, users with a site payroll grant can open **Site Office → Salary & Payroll**. Configure salary revisions and draft payroll policies before generating attendance-based drafts. Management confirmation is required before approvals. The workspace supports Excel import, advance deductions, payment records, project allocations, and payroll reports.

Codex maintains the frontend and version-controlled Supabase migrations. Existing Lovable integration files are preserved. See the [payroll backend and deployment guide](docs/payroll-backend.md).

## Backend migration planning

The [fresh standalone deployment runbook](docs/supabase-migration.md) covers the Supabase baseline and payroll, native Auth and initial Developer, private Storage, Vercel, verification and rollback. Use `.env.example` for local settings. The Lovable Cloud demo remains independent.
