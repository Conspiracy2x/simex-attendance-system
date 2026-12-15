import {
  PROFILE_FIELDS,
  PAYMENT_FIELDS,
  cleanProfile,
  cleanPayment,
  cleanMobile,
  profileIssue,
  paymentIssue,
  validMobile,
} from "./employee-fields";
import type { ProfileDetails, PaymentDetails } from "./employee-fields";

// Validation for employee spreadsheets (Excel or CSV). Pure, so it is tested without a file.
export const IMPORT_HEADERS = [
  "Employee ID",
  "Name",
  "Designation",
  "Staff Type",
  "Employment Type",
  "Mobile",
  "Joining Date",
  "Team",
  ...Object.values(PROFILE_FIELDS),
  ...Object.values(PAYMENT_FIELDS),
] as const;
export const EMPLOYMENT_TYPES = ["permanent", "contract", "daily", "temporary"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface ImportRow {
  employee_code: string;
  full_name: string;
  designation: string;
  staff_type?: string;
  employment_type: EmploymentType;
  mobile_number: string;
  joining_date: string | null;
  team_id: string | null;
  profile_details?: ProfileDetails;
}
export type ImportValues = Record<(typeof IMPORT_HEADERS)[number], string>;

export interface ImportDraft {
  line: number;
  values: ImportValues;
  legacyDepartment?: string;
}

export interface ImportEntry extends ImportDraft {
  status: "new" | "existing" | "invalid";
  problems: string[];
  teamName: string;
  missingTeamKey: string | null;
  employee?: ImportRow;
  payment?: PaymentDetails;
}

export interface ImportResult {
  entries: ImportEntry[];
  newEmployees: ImportEntry[];
  existingCount: number;
  invalidCount: number;
  missingTeams: Map<string, string>;
}

const EMPLOYMENT_ALIASES = new Map<string, EmploymentType>([
  ["permanent", "permanent"],
  ["permanent employee", "permanent"],
  ["permanent worker", "permanent"],
  ["contract", "contract"],
  ["contractual", "contract"],
  ["contract employee", "contract"],
  ["contract worker", "contract"],
  ["contractual employee", "contract"],
  ["contractual worker", "contract"],
  ["daily", "daily"],
  ["daily worker", "daily"],
  ["daily wage", "daily"],
  ["daily wage worker", "daily"],
  ["daily wager", "daily"],
  ["temporary", "temporary"],
  ["temp", "temporary"],
  ["temporary employee", "temporary"],
  ["temporary worker", "temporary"],
]);

function tidy(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function teamKey(name: string): string {
  return tidy(name).toLowerCase();
}

// A stable spelling lets concurrent imports share the existing (site_id, name) unique key.
function newTeamName(key: string): string {
  return key.replace(
    /(^| )([a-z])/g,
    (_, space: string, letter: string) => space + letter.toUpperCase(),
  );
}

export function importTeamIndex<T extends { name: string }>(teams: readonly T[]): Map<string, T> {
  const index = new Map<string, T>();
  for (const team of teams) {
    const key = teamKey(team.name);
    if (!index.has(key)) index.set(key, team);
  }
  return index;
}

export function normalizeEmploymentType(value: string): EmploymentType | undefined {
  return EMPLOYMENT_ALIASES.get(tidy(value.replace(/[-_]+/g, " ")).toLowerCase() || "daily");
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function toCsv(rows: readonly (readonly (string | number | null)[])[]): string {
  return rows
    .map((r) =>
      r
        .map((v) =>
          v === null
            ? ""
            : /[",\n\r]/.test(String(v))
              ? `"${String(v).replace(/"/g, '""')}"`
              : String(v),
        )
        .join(","),
    )
    .join("\r\n");
}

function isoDate(value: string): string | null | undefined {
  const v = value.trim();
  if (v === "") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  const out = iso
    ? v
    : dmy
      ? `${dmy[3]}-${dmy[2]?.padStart(2, "0")}-${dmy[1]?.padStart(2, "0")}`
      : null;
  if (!out || out.startsWith("0000")) return undefined;
  const date = new Date(`${out}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== out ? undefined : out;
}

export function readImportDrafts(table: readonly (readonly string[])[]): ImportDraft[] {
  const headings = (row: readonly string[]) => row.map((value) => tidy(value).toLowerCase());
  const line = table.slice(0, 40).findIndex((row, index) => {
    const cells = headings(row);
    return cells.includes("name") && (index === 0 || cells.includes("employee id"));
  });
  if (line < 0) throw new Error('Find a heading row containing "Employee ID" and "Name".');
  const header = headings(table[line] ?? []);
  const columns = IMPORT_HEADERS.map((name) =>
    name === "Staff Type"
      ? (["staff type", "staff", "stuff"]
          .map((alias) => header.indexOf(alias))
          .find((index) => index >= 0) ?? -1)
      : header.indexOf(name.toLowerCase()),
  );
  const legacyColumn = header.indexOf("department");
  if (columns[1] === -1) throw new Error('Line 1 must contain the column title "Name".');
  return table.flatMap((row, i) =>
    i <= line ||
    row.every((cell) => cell.trim() === "") ||
    (!row[columns[0] ?? -1]?.trim() &&
      /^(?:sub ?total|grand total|totals?)(?:\b|$)/i.test(row[columns[1] ?? -1]?.trim() ?? ""))
      ? []
      : [
          {
            line: i + 1,
            ...(row[legacyColumn]?.trim() ? { legacyDepartment: row[legacyColumn].trim() } : {}),
            values: Object.fromEntries(
              IMPORT_HEADERS.map((name, col) => [name, row[columns[col] ?? -1]?.trim() ?? ""]),
            ) as ImportValues,
          },
        ],
  );
}

export function validateImport(
  drafts: readonly ImportDraft[],
  existingCodes: ReadonlySet<string>,
  teams: readonly { id: string; name: string }[],
  allowPayment = false,
): ImportResult {
  const entries: ImportEntry[] = [];
  const newEmployees: ImportEntry[] = [];
  const missingTeams = new Map<string, string>();
  let existingCount = 0;
  let invalidCount = 0;
  const seen = new Set<string>();
  const knownTeams = importTeamIndex(teams);

  for (const draft of drafts) {
    const { values } = draft;
    const problems: string[] = [];
    const entry: ImportEntry = {
      ...draft,
      status: "invalid",
      problems,
      teamName: "",
      missingTeamKey: null,
    };
    entries.push(entry);
    const code = values["Employee ID"].trim();
    const codeKey = code.toLowerCase();
    if (code && existingCodes.has(codeKey)) {
      entry.status = "existing";
      existingCount++;
      continue;
    }

    const name = values.Name.trim();
    if (!code) problems.push("Enter an employee ID.");
    else if (code.length > 30) problems.push("Employee ID must be 30 characters or fewer.");
    else if (seen.has(codeKey)) problems.push(`Employee ID ${code} already appears in this file.`);
    if (!name) problems.push("Enter a name.");
    else if (name.length > 120) problems.push("Name must be 120 characters or fewer.");
    const type = normalizeEmploymentType(values["Employment Type"]);
    if (!type) problems.push("Choose Permanent, Contractual, Daily Worker or Temporary.");
    const joined = isoDate(values["Joining Date"]);
    if (joined === undefined)
      problems.push("Enter a valid joining date in YYYY-MM-DD or DD/MM/YYYY format.");

    const key = teamKey(values.Team);
    const assigned = key !== "" && key !== "unassigned";
    const match = assigned ? knownTeams.get(key) : undefined;
    const teamName = match?.name ?? (assigned ? newTeamName(key) : "");
    if (teamName.length > 80) problems.push("Team name must be 80 characters or fewer.");
    entry.teamName = teamName;
    const profile = cleanProfile(
      Object.fromEntries(
        Object.entries(PROFILE_FIELDS).map(([key, column]) => [key, values[column] ?? ""]),
      ),
    );
    const payment = cleanPayment(
      Object.fromEntries(
        Object.entries(PAYMENT_FIELDS).map(([key, column]) => [key, values[column] ?? ""]),
      ),
    );
    const hasPayment = Object.keys(payment).length > 0;
    const personalError = profileIssue(profile);
    const payError = hasPayment
      ? allowPayment
        ? paymentIssue(payment)
        : "Payment details need explicit access. Remove the payment columns or ask an authorized user to import this row."
      : null;
    const staffType = values["Staff Type"].trim();
    if (staffType.length > 80) problems.push("Staff Type must be 80 characters or fewer.");
    const mobile = cleanMobile(values.Mobile);
    if (mobile && !validMobile(mobile)) problems.push("Enter a valid Bangladesh mobile number.");
    if (personalError) problems.push(personalError);
    if (payError) problems.push(payError);

    if (problems.length || !type || joined === undefined) {
      invalidCount++;
      continue;
    }

    seen.add(codeKey);
    entry.status = "new";
    if (assigned && !match) {
      entry.missingTeamKey = key;
      missingTeams.set(key, teamName);
    }
    entry.employee = {
      employee_code: code,
      full_name: name,
      designation: values.Designation.trim().slice(0, 80),
      ...(staffType ? { staff_type: staffType } : {}),
      employment_type: type,
      mobile_number: mobile || "",
      ...(Object.keys(profile).length ? { profile_details: profile } : {}),
      joining_date: joined,
      team_id: match?.id ?? null,
    };
    if (hasPayment) entry.payment = payment;
    newEmployees.push(entry);
  }
  return { entries, newEmployees, existingCount, invalidCount, missingTeams };
}
