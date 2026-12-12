import { useQuery } from "@tanstack/react-query";

import {
  attendancePeople,
  fetchCalendar,
  fetchDays,
  fetchEmployees,
  indexDays,
  soKeys,
} from "@/lib/site-office";

/** Workers, recorded days and the calendar (rules, holidays, approved leave) for a site and period. */
export function useRange(siteId: string, from: string, to: string) {
  return useQuery({
    queryKey: [...soKeys.days(siteId, from, to), "range"],
    enabled: from <= to,
    queryFn: async () => {
      const [employees, days, cal] = await Promise.all([
        fetchEmployees(siteId),
        fetchDays(from, to, siteId),
        fetchCalendar(siteId, from, to),
      ]);
      return { employees: attendancePeople(employees, days), days: indexDays(days), cal };
    },
  });
}
