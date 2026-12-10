import type { DayEvents } from "@/lib/attendance-rules";

export const HISTORICAL_STATUSES = [
  "present",
  "half_day",
  "absent",
  "leave",
  "holiday",
  "rest_day",
] as const;

export type HistoricalHours = {
  regularMinutes: number;
  additionalMinutes: number;
  overtimeMinutes: number;
  status: (typeof HISTORICAL_STATUSES)[number];
  overtimeReviewed?: boolean;
  source?: "manual" | "excel";
  punches?:
    | (Record<keyof DayEvents, number | null> & Partial<Record<"oi" | "oo", number | null>>)
    | null
    | undefined;
  remarks?: string;
};

export type HistoricalAttendanceRow = HistoricalHours & {
  employeeId: string;
  date: string;
  reference: string | null;
};
