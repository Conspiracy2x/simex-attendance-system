import { downloadBlob } from "./site-office";
import { formatMoney } from "./payroll/money";

type Value = string | number | null;
type ColumnType = "duration" | "money" | "date" | "text";
type WorkbookRow = readonly Value[];

export const EXCEL_DURATION_FORMAT = '[<0.0416666666666666][m]"m";[h]"h "mm"m"';
export const DURATION_HEADING = /(?:\((?:min|minutes)\)$| minutes$|^(?:Break|Worked|Overtime)$)/i;
export const reportDuration = (heading: string) => DURATION_HEADING.test(heading);

const line = { bottomBorderStyle: "thin" as const, bottomBorderColor: "#000000" };
const base = { textColor: "#000000", fontSize: 11, height: 18, alignVertical: "center" as const };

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
  const cell = (value: Value, index: number) => {
    const kind = kinds[index];
    if (
      value !== null &&
      value !== "" &&
      (kind === "duration" || kind === "money") &&
      Number.isFinite(Number(value))
    ) {
      return {
        ...base,
        value: Number(value) / (kind === "duration" ? 1440 : 1),
        format: kind === "duration" ? EXCEL_DURATION_FORMAT : "#,##0.00",
        align: "right" as const,
      };
    }
    if (kind === "date" && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return {
        ...base,
        value: new Date(`${value}T00:00:00.000Z`),
        format: "yyyy-mm-dd",
        align: "center" as const,
      };
    }
    return { ...base, value: value ?? "", ...(kind === "text" ? { format: "@" } : {}) };
  };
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
    ...base,
    ...line,
    height: 25,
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
    columns: headers.map((key, i) => ({
      width: Math.max(
        kinds[i] === "duration" ? 23 : 13,
        Math.min(
          52,
          rows
            .slice(0, 500)
            .reduce((size, row) => Math.max(size, String(row[i] ?? "").length + 2), key.length + 3),
        ),
      ),
    })),
    data: [
      ...metadata,
      headings,
      ...rows.map((row) => row.map(cell)),
      ...(totals
        ? [
            totals.map((value, index) => ({
              ...cell(value, index),
              ...line,
              fontWeight: "bold" as const,
            })),
          ]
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
