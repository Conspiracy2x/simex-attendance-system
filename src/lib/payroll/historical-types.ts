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
};

export type HistoricalAttendanceRow = HistoricalHours & {
  employeeId: string;
  date: string;
  reference: string | null;
};
