import type { DayEvents, ShiftType } from "@/lib/attendance-rules";

export const HISTORICAL_STATUSES = [
  "present",
  "half_day",
  "absent",
  "leave",
  "holiday",
  "rest_day",
] as const;

export type OfficeWork = {
  checkIn: number | null;
  checkout: number | null;
  breakMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  updatedAt: string;
};

export type HistoricalHours = {
  regularMinutes: number;
  additionalMinutes: number;
  overtimeMinutes: number;
  status: (typeof HISTORICAL_STATUSES)[number];
  shiftType?: ShiftType | null | undefined;
  breakMinutes?: number | null | undefined;
  exceptionReason?: string;
  exceptionConfirmed?: true;
  overtimeReviewed?: boolean;
  source?: "manual" | "excel" | "head_office" | "head_office_excel";
  office?: OfficeWork | null;
  punches?:
    | (Record<keyof DayEvents, number | null> &
        Partial<Record<"oi" | "oo", number | null>> & {
          workbookValidated?: true | undefined;
          breakMinutes?: number | undefined;
        })
    | null
    | undefined;
  remarks?: string;
};

export type HistoricalAttendanceRow = HistoricalHours & {
  employeeId: string;
  date: string;
  reference: string | null;
};

export type HistoricalImportMode = "calculate" | "use_hours";

export type HistoricalWorkbookRow = Omit<
  HistoricalAttendanceRow,
  "regularMinutes" | "additionalMinutes" | "overtimeMinutes"
> & {
  regularMinutes: number | null;
  additionalMinutes: number | null;
  overtimeMinutes: number | null;
  totalMinutes?: number;
  importMode?: HistoricalImportMode;
};

export type HistoricalWorkbookCheck = {
  issue: string | null;
  hours: Pick<
    HistoricalHours,
    "regularMinutes" | "additionalMinutes" | "overtimeMinutes" | "punches"
  > | null;
};
