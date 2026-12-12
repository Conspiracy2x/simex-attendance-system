import { useMemo } from "react";

import { rulesForDate, type Policy } from "@/lib/attendance-rules";
import { dayFacts, type DayFacts, type Summary } from "@/lib/day-breakdown";
import {
  attendancePeople,
  dayKey,
  summarize,
  type AttendancePerson,
  type Site,
} from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { useCalendar, useDay, useEmployees } from "./queries";

export interface BoardRow {
  e: AttendancePerson;
  s: Summary & { corrected: boolean; remarks?: string };
  f: DayFacts;
}
/** Every worker's day at a site on one date. The dashboard numbers and the daily lists both come from this. */
export function useDayBoard(site: Site, date: string) {
  const { now } = useSiteOffice();
  const isToday = date === now.date;
  const employees = useEmployees(site.id);
  const day = useDay(site.id, date, isToday);
  const calendar = useCalendar(site.id, date, date);
  const board = useMemo<{ rows: BoardRow[]; policy: Policy } | null>(() => {
    if (!employees.data || !day.data || !calendar.data) return null;
    const days = day.data;
    const cal = calendar.data;
    const policy = rulesForDate(cal.versions, date).policy;
    const rows = attendancePeople(employees.data, days.values())
      .filter((e) => e.status === "active" || days.has(dayKey(e.id, date)))
      .map((e) => {
        const s = summarize(e.id, site.id, date, days, cal, now);
        return { e, s, f: dayFacts(s, policy, isToday ? now.minutes : null) };
      });
    return { rows, policy };
  }, [employees.data, day.data, calendar.data, date, site.id, now, isToday]);
  return {
    board,
    isToday,
    isPending: employees.isPending || day.isPending || calendar.isPending,
    isError: employees.isError || day.isError || calendar.isError,
    retry: () => void Promise.all([employees.refetch(), day.refetch(), calendar.refetch()]),
  };
}
