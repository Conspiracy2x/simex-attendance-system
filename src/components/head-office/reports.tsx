import { attendanceWorkbook } from "@/lib/monthly-workbooks";
import { downloadReportWorkbook, reportTotals } from "@/lib/report-workbook";
import { PanelError, PanelLoading } from "@/components/developer/panel-states";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useSiteOffice } from "@/components/site-office/context";
import { Empty, inputClass, PageTitle, Stat } from "@/components/site-office/ui";
import { Button } from "@/components/ui/button";
import { formatClock, formatDate, formatDuration } from "@/lib/attendance-rules";
import { getOfficeReport, officeStatus } from "@/lib/head-office";
import { loadMonthlyAttendance } from "@/lib/monthly-attendance";
import { toCsv } from "@/lib/employee-import";
import { downloadBlob, type Site } from "@/lib/site-office";

export function OfficeReports({
  site,
  daily = false,
  initialDate,
  initialSearch = "",
}: {
  site: Site;
  daily?: boolean;
  initialDate?: string;
  initialSearch?: string;
}) {
  const { now } = useSiteOffice();
  const [from, setFrom] = useState(
    daily ? (initialDate ?? now.date) : `${now.date.slice(0, 7)}-01`,
  );
  const [end, setEnd] = useState(now.date);
  const to = daily ? from : end;
  const [search, setSearch] = useState(initialSearch);
  const [overtimeOnly, setOvertimeOnly] = useState(false);
  const range = (Date.parse(to) - Date.parse(from)) / 86400000;
  const valid = range >= 0 && range <= 30;
  const records = useQuery({
    queryKey: ["head-office", site.id, "report", from, to],
    queryFn: () => getOfficeReport(site.id, from, to),
    enabled: valid,
  });
  const rows = (records.data ?? []).filter(
    (row) =>
      `${row.name} ${row.code}`.toLowerCase().includes(search.toLowerCase().trim()) &&
      (!overtimeOnly || row.overtime > 0),
  );
  const totals = rows.reduce(
    (total, row) => ({
      worked: total.worked + row.regular + row.additional + row.overtime,
      overtime: total.overtime + row.overtime,
    }),
    { worked: 0, overtime: 0 },
  );
  const headers = [
    "Employee ID",
    "Employee",
    "Staff Type",
    "Designation",
    "Date",
    "Status",
    "Check-in",
    "Checkout",
    "Break (min)",
    "Regular (min)",
    "Additional (min)",
    "Eligible overtime (min)",
    "Worked (min)",
    "Late (min)",
    "Early (min)",
    "Source",
    "Remarks",
  ];
  const exportRows = rows.map((row) => [
    row.code,
    row.name,
    row.staffType ?? "",
    row.designation ?? "",
    row.date,
    officeStatus(row),
    formatClock(row.office.checkIn),
    formatClock(row.office.checkout),
    row.office.breakMinutes,
    row.regular,
    row.additional,
    row.overtime,
    row.regular + row.additional + row.overtime,
    row.office.lateMinutes,
    row.office.earlyMinutes,
    row.source === "head_office_excel" ? "Excel" : "Office entry",
    row.remarks,
  ]);
  const fileBase = `head-office-attendance-${from}-${to}`;
  async function exportWorkbook() {
    const totalsRow = reportTotals(headers, exportRows).map((value, index) =>
      index === 0 || ["Eligible overtime (min)", "Worked (min)"].includes(headers[index] ?? "")
        ? value
        : null,
    );
    await downloadReportWorkbook(`${fileBase}.xlsx`, {
      title: overtimeOnly ? "Overtime report" : "Attendance report",
      context: `${site.name} · ${from} to ${to}`,
      headers,
      rows: exportRows,
      sheet: "Head Office",
      totals: totalsRow,
    });
  }
  function exportCsv() {
    const safeRows = exportRows.map((row) =>
      row.map((value) =>
        typeof value === "string" && /^\s*[=+@-]/.test(value) ? `'${value}` : value,
      ),
    );
    downloadBlob(
      new Blob([`\uFEFF${toCsv([headers, ...safeRows])}`], { type: "text/csv" }),
      `${fileBase}.csv`,
    );
  }

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  async function exportMonthlyAttendance() {
    const month = from.slice(0, 7);
    setExporting(true);
    setExportError("");
    try {
      const people = await loadMonthlyAttendance(site, month, now);
      const matching = people.filter(({ name, code }) =>
        `${name} ${code}`.toLowerCase().includes(search.trim().toLowerCase()),
      );
      await downloadReportWorkbook(
        `SIMEX_Attendance_${site.code}_${month}.xlsx`,
        attendanceWorkbook(site, month, now.date, matching),
      );
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : "Could not prepare Attendance Excel.",
      );
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="grid gap-4">
      <PageTitle
        title={daily ? "Daily attendance" : "Office reports"}
        description="Review recorded hours, late arrivals and eligible overtime."
      >
        {!daily && (
          <Button
            variant="outline"
            disabled={exporting || !valid || from.slice(0, 7) !== to.slice(0, 7)}
            onClick={() => void exportMonthlyAttendance()}
          >
            Download Attendance Excel
          </Button>
        )}
        {exportError && (
          <p role="alert" className="text-sm text-destructive">
            {exportError}
          </p>
        )}
        <Button
          className="print:hidden"
          variant="outline"
          disabled={!rows.length || !valid}
          onClick={exportCsv}
        >
          CSV
        </Button>
        <Button
          className="print:hidden"
          variant="outline"
          disabled={!rows.length || !valid}
          onClick={() => window.print()}
        >
          Print / PDF
        </Button>
        <Button
          className="print:hidden"
          disabled={!rows.length || !valid}
          onClick={() => void exportWorkbook()}
        >
          Download Excel
        </Button>
      </PageTitle>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1 text-sm">
          {daily ? "Date" : "From"}
          <input
            className={inputClass}
            type="date"
            value={from}
            max={now.date}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        {!daily && (
          <label className="grid gap-1 text-sm">
            To
            <input
              className={inputClass}
              type="date"
              value={end}
              max={now.date}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
        )}
        <label className="grid gap-1 text-sm">
          Employee
          <input
            className={inputClass}
            value={search}
            placeholder="Search name or ID"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="flex min-h-11 items-center gap-2 self-end text-sm">
          <input
            type="checkbox"
            checked={overtimeOnly}
            onChange={(event) => setOvertimeOnly(event.target.checked)}
          />{" "}
          Overtime only
        </label>
      </div>
      {!valid ? (
        <p role="status" className="text-sm">
          Choose a range of up to 31 days.
        </p>
      ) : records.isPending ? (
        <PanelLoading />
      ) : records.isError ? (
        <PanelError onRetry={() => void records.refetch()} />
      ) : rows.length ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Entries" value={rows.length} />
            <Stat label="Worked" value={formatDuration(totals.worked)} />
            <Stat label="Eligible overtime" value={formatDuration(totals.overtime)} />
          </div>
          <ul className="grid gap-2 print:hidden">
            {rows.map((row) => (
              <li
                key={`${row.id}-${row.date}`}
                className="grid min-w-0 gap-1 rounded-lg border bg-card p-3 text-sm md:grid-cols-3"
              >
                <span className="min-w-0 break-words">
                  <strong>{row.name}</strong> · {row.code}
                  <span className="block text-xs text-muted-foreground">
                    Staff Type: {row.staffType}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    Designation: {row.designation}
                  </span>
                </span>
                <span>
                  {formatDate(row.date)} · {officeStatus(row)}
                </span>
                <span>
                  {formatClock(row.office.checkIn)}–{formatClock(row.office.checkout)} ·{" "}
                  {formatDuration(row.overtime)} overtime
                </span>
              </li>
            ))}
          </ul>
          <table className="hidden w-full border-collapse text-[9px] print:table">
            <thead>
              <tr>
                {headers.map((header) => (
                  <th key={header} className="border p-1 text-left">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {exportRows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, col) => (
                    <td key={col} className="border p-1">
                      {typeof cell === "number" && headers[col]?.endsWith("(min)")
                        ? formatDuration(cell)
                        : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <Empty title="No recorded attendance">
          <p>Try another date or employee.</p>
        </Empty>
      )}
    </div>
  );
}
