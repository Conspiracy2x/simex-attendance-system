import { downloadBlob } from "./site-office";
import { formatMoney } from "./payroll/money";

type Value = string | number | null | { minutes: number; status: "half_day" };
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
  headerGroups = [],
  widths,
  moneyFormat = "#,##0.00",
  rows,
  totals,
  subtotalRows = [],
  types,
  sheet = "Report",
  freezeColumns = 0,
  filter = false,
}: {
  title?: string;
  context?: string;
  headers: readonly string[];
  headerGroups?: readonly { title: string; columns: number }[];
  widths?: readonly (number | undefined)[];
  moneyFormat?: string;
  rows: readonly WorkbookRow[];
  totals?: WorkbookRow;
  subtotalRows?: readonly WorkbookRow[];
  types?: readonly (ColumnType | undefined)[];
  sheet?: string;
  freezeColumns?: number;
  filter?: boolean;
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
    width:
      widths?.[index] ??
      Math.max(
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
    if (kind === "duration" && typeof value === "object" && value !== null) {
      return {
        ...tableCell,
        value: value.minutes / 1440,
        format: `${excelDurationFormat(value.minutes)}" · Half day"`,
        align: "right" as const,
      };
    }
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
        format: kind === "duration" ? excelDurationFormat(number) : moneyFormat,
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
      ...(value === null && filter ? {} : { value: typeof value === "object" ? "" : value }),
      ...(lines > 1 ? { wrap: true, height: Math.min(408, lines * 15 + 3) } : {}),
      ...(kind === "text" && value !== null ? { format: "@" } : {}),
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
  const groupedHeading = headerGroups.flatMap(({ title, columns }) => [
    {
      ...tableCell,
      value: title,
      height: 23,
      align: "center" as const,
      fontWeight: "bold" as const,
      ...(columns > 1 ? { columnSpan: columns } : {}),
    },
    ...Array<null>(columns - 1).fill(null),
  ]);
  return {
    sheet,
    ...(headers.length > 8 ? { orientation: "landscape" as const } : {}),
    showGridLines: false,
    stickyRowsCount: metadata.length + (groupedHeading.length ? 2 : 1),
    ...(freezeColumns ? { stickyColumnsCount: freezeColumns } : {}),
    columns,
    data: [
      ...metadata,
      ...(groupedHeading.length ? [groupedHeading] : []),
      headings,
      ...rows.map(tableRow),
      ...subtotalRows.map((row) =>
        tableRow(row).map((value) => ({ ...value, fontWeight: "bold" as const })),
      ),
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
  const columnName = (index: number) => {
    let result = "";
    for (let n = index; n > 0; n = Math.floor((n - 1) / 26))
      result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
    return result;
  };
  const lastCol = columnName(options.headers.length);
  const headerRow = options.headerGroups?.length ? 4 : 3;
  const firstPrintHeading = options.headerGroups?.length ? 3 : headerRow;
  const lastRow =
    headerRow +
    options.rows.length +
    (options.subtotalRows?.length ?? 0) +
    Number(!!options.totals);
  if (options.filter) {
    const sheetPath = "xl/worksheets/sheet1.xml";
    const sheetXml = strFromU8(parts[sheetPath]!);
    parts[sheetPath] = strToU8(
      sheetXml.replace(
        "</sheetData>",
        `</sheetData><autoFilter ref="A${headerRow}:${lastCol}${headerRow + options.rows.length}"/>`,
      ),
    );
  }
  const name = (options.sheet ?? "Report")
    .replaceAll("'", "''")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;");
  const printTitles =
    `<definedName name="_xlnm.Print_Titles" localSheetId="0">'${name}'!$${firstPrintHeading}:$${headerRow}</definedName>` +
    (options.filter
      ? `<definedName name="_xlnm.Print_Area" localSheetId="0">'${name}'!$A$1:$${lastCol}$${lastRow}</definedName>`
      : "");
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
