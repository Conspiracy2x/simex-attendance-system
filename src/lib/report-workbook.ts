import { downloadBlob } from "./site-office";
import { formatMoney } from "./payroll/money";

type Value = string | number | null;
type ColumnType = "duration" | "money" | "date" | "text";
type WorkbookRow = readonly Value[];

export const DURATION_HEADING = /(?:\((?:min|minutes)\)$| minutes$|^(?:Break|Worked|Overtime)$)/i;
export const reportDuration = (heading: string) => DURATION_HEADING.test(heading);

const base = { textColor: "#000000", fontSize: 11, height: 18, alignVertical: "center" as const };
const tableCell = {
  ...base,
  backgroundColor: "#FFFFFF",
  borderStyle: "thin" as const,
  borderColor: "#000000",
};

function excelDurationFormat(minutes: number) {
  // Choose labels per cell. The elapsed-time tokens still read the numeric day fraction.
  const wholeMinutes = Math.floor(Math.abs(minutes));
  const hours = Math.floor(wholeMinutes / 60);
  const remainder = wholeMinutes % 60;
  const minuteLabel = remainder === 1 ? "minute" : "minutes";
  if (hours === 0) return `[m]" ${minuteLabel}"`;
  const hourLabel = hours === 1 ? "hour" : "hours";
  return remainder === 0 ? `[h]" ${hourLabel}"` : `[h]" ${hourLabel} "m" ${minuteLabel}"`;
}

export function reportSheet({
  title,
  context,
  headers,
  rows,
  totals,
  types,
  sheet = "Report",
}: {
  title?: string;
  context?: string;
  headers: readonly string[];
  rows: readonly WorkbookRow[];
  totals?: WorkbookRow;
  types?: readonly (ColumnType | undefined)[];
  sheet?: string;
}) {
  const kinds = headers.map(
    (key, index) =>
      types?.[index] ??
      (title && reportDuration(key)
        ? "duration"
        : title && /\(BDT\)$/.test(key)
          ? "money"
          : title && key === "Date"
            ? "date"
            : undefined),
  );
  const columns = headers.map((key, index) => ({
    width: Math.max(
      kinds[index] === "duration" ? 26 : 13,
      Math.min(
        52,
        rows.slice(0, 500).reduce((width, row) => {
          const value = String(row[index] ?? "");
          return Math.max(width, value.length + 2);
        }, key.length + 3),
      ),
    ),
  }));
  const cell = (value: Value, index: number) => {
    const kind = kinds[index];
    if (
      value !== null &&
      value !== "" &&
      (kind === "duration" || kind === "money") &&
      Number.isFinite(Number(value))
    ) {
      const number = Number(value);
      return {
        ...tableCell,
        value: kind === "duration" ? number / 1440 : number,
        format: kind === "duration" ? excelDurationFormat(number) : "#,##0.00",
        align: "right" as const,
      };
    }
    if (kind === "date" && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return {
        ...tableCell,
        value: new Date(`${value}T00:00:00.000Z`),
        format: "yyyy-mm-dd",
        align: "center" as const,
      };
    }
    const available = (columns[index]?.width ?? 13) - 2;
    const lines =
      typeof value === "string"
        ? value
            .split(/\r?\n/)
            .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / available)), 0)
        : 1;
    return {
      ...tableCell,
      value: value ?? "",
      ...(lines > 1 ? { wrap: true, height: Math.min(408, lines * 15 + 3) } : {}),
      ...(kind === "text" ? { format: "@" } : {}),
    };
  };
  // Styles belong on the blank cells too, including the trailing cells of totals rows.
  const tableRow = (row: WorkbookRow) =>
    Array.from({ length: Math.max(headers.length, row.length) }, (_, i) => cell(row[i] ?? null, i));
  const metadata = title
    ? [
        [
          {
            ...base,
            value: title,
            height: 24,
            fontSize: 15,
            fontWeight: "bold" as const,
            columnSpan: headers.length,
          },
        ],
        [{ ...base, value: context ?? "", columnSpan: headers.length }],
      ]
    : [];
  const headings = headers.map((value, i) => ({
    ...tableCell,
    height: 31,
    value:
      kinds[i] === "duration" ? value.replace(/\s*(?:\((?:min|minutes)\)| minutes)$/i, "") : value,
    fontWeight: "bold" as const,
    wrap: true,
  }));
  return {
    sheet,
    ...(headers.length > 8 ? { orientation: "landscape" as const } : {}),
    showGridLines: false,
    stickyRowsCount: metadata.length + 1,
    columns,
    data: [
      ...metadata,
      headings,
      ...rows.map(tableRow),
      ...(totals
        ? [tableRow(totals).map((value) => ({ ...value, fontWeight: "bold" as const }))]
        : []),
    ],
  };
}

export async function createReportWorkbook(options: Parameters<typeof reportSheet>[0]) {
  const { default: writeExcel } = await import("write-excel-file/browser");
  const workbook = await writeExcel([reportSheet(options)]).toBlob();
  if (!options.title) return workbook;
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
  const parts = unzipSync(new Uint8Array(await workbook.arrayBuffer()));
  const path = "xl/workbook.xml";
  const name = (options.sheet ?? "Report")
    .replaceAll("'", "''")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
  const printTitles = `<definedName name="_xlnm.Print_Titles" localSheetId="0">'${name}'!$3:$3</definedName>`;
  const xml = strFromU8(parts[path]!);
  parts[path] = strToU8(
    xml.includes("</definedNames>")
      ? xml.replace("</definedNames>", `${printTitles}</definedNames>`)
      : xml.includes("<definedNames/>")
        ? xml.replace("<definedNames/>", `<definedNames>${printTitles}</definedNames>`)
        : xml.replace("</sheets>", `</sheets><definedNames>${printTitles}</definedNames>`),
  );
  return new Blob([new Uint8Array(zipSync(parts))], { type: workbook.type });
}

export async function downloadReportWorkbook(
  filename: string,
  options: Parameters<typeof reportSheet>[0],
) {
  downloadBlob(await createReportWorkbook(options), filename);
}

export function reportTotals(headers: readonly string[], rows: readonly WorkbookRow[]) {
  return headers.map((header, index) => {
    if (index === 0) return "Total";
    const values = rows.flatMap((row) =>
      row[index] == null || row[index] === "" ? [] : [String(row[index])],
    );
    if (reportDuration(header) && values.length)
      return values.reduce((sum, value) => sum + Number(value), 0);
    if (/\(BDT\)$/.test(header) && values.length)
      return formatMoney(values.reduce((sum, value) => sum + BigInt(value.replace(".", "")), 0n));
    return null;
  });
}
