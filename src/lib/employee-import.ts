// Validation for employee spreadsheets (Excel or CSV). Pure, so it is tested without a file.
export const IMPORT_HEADERS = [
  "Employee ID",
  "Name",
  "Designation",
  "Department",
  "Employment Type",
  "Mobile",
  "Joining Date",
  "Team",
] as const;
export const EMPLOYMENT_TYPES = ["permanent", "contract", "daily", "temporary"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export interface ImportRow {
  employee_code: string;
  full_name: string;
  designation: string;
  department: string;
  employment_type: EmploymentType;
  mobile_number: string;
  joining_date: string | null;
  team_id: string | null;
}
export interface ImportIssue {
  line: number;
  message: string;
}
export interface ImportResult {
  rows: ImportRow[];
  issues: ImportIssue[];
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
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  const out = iso
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : dmy
      ? `${dmy[3]}-${dmy[2]?.padStart(2, "0")}-${dmy[1]?.padStart(2, "0")}`
      : null;
  if (!out || Number.isNaN(Date.parse(`${out}T00:00:00Z`))) return undefined;
  return out;
}

/** Checks every data row. A row with any problem is left out and reported with its line number. */
export function validateImport(
  table: readonly (readonly string[])[],
  existingCodes: ReadonlySet<string>,
  teams: readonly { id: string; name: string }[],
): ImportResult {
  const issues: ImportIssue[] = [];
  const rows: ImportRow[] = [];
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name.toLowerCase());
  const idx = {
    code: col("Employee ID"),
    name: col("Name"),
    designation: col("Designation"),
    department: col("Department"),
    type: col("Employment Type"),
    mobile: col("Mobile"),
    joined: col("Joining Date"),
    team: col("Team"),
  };
  if (idx.code < 0 || idx.name < 0)
    return {
      rows,
      issues: [
        {
          line: 1,
          message:
            'The first row must contain the column titles "Employee ID" and "Name". Download the template to see the layout.',
        },
      ],
    };
  const seen = new Set<string>();
  const teamByName = new Map(teams.map((t) => [t.name.trim().toLowerCase(), t.id]));
  table.slice(1).forEach((raw, i) => {
    const line = i + 2;
    const get = (n: number) => (n < 0 ? "" : (raw[n] ?? "").trim());
    if (raw.every((c) => c.trim() === "")) return;
    const problems: string[] = [];
    const code = get(idx.code);
    const name = get(idx.name);
    if (!code) problems.push("Employee ID is missing");
    else if (code.length > 30) problems.push("Employee ID is longer than 30 characters");
    else if (seen.has(code.toLowerCase()))
      problems.push(`Employee ID ${code} appears more than once in this file`);
    else if (existingCodes.has(code.toLowerCase()))
      problems.push(`Employee ID ${code} already exists`);
    if (!name) problems.push("Name is missing");
    else if (name.length > 120) problems.push("Name is longer than 120 characters");
    const typeRaw = get(idx.type).toLowerCase() || "daily";
    const type = EMPLOYMENT_TYPES.find((t) => t === typeRaw);
    if (!type) problems.push(`Employment Type must be one of: ${EMPLOYMENT_TYPES.join(", ")}`);
    const joined = isoDate(get(idx.joined));
    if (joined === undefined) problems.push("Joining Date must look like 2026-01-31 or 31/01/2026");
    const teamName = get(idx.team);
    const teamId = teamName ? teamByName.get(teamName.toLowerCase()) : null;
    if (teamName && !teamId) problems.push(`Team "${teamName}" does not exist at this site`);
    if (problems.length > 0 || !type || joined === undefined) {
      issues.push({ line, message: problems.join("; ") });
      return;
    }
    seen.add(code.toLowerCase());
    rows.push({
      employee_code: code,
      full_name: name,
      designation: get(idx.designation).slice(0, 80),
      department: get(idx.department).slice(0, 80),
      employment_type: type,
      mobile_number: get(idx.mobile).slice(0, 30),
      joining_date: joined,
      team_id: teamId ?? null,
    });
  });
  return { rows, issues };
}
