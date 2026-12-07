import { useQuery } from "@tanstack/react-query";

import {
  SLOW_STALE_MS,
  fetchCalendar,
  fetchDays,
  fetchEmployees,
  fetchStaff,
  fetchTeams,
  indexDays,
  soKeys,
} from "@/lib/site-office";

// Shared reads: every page that needs the same list reuses one request and one cached copy.
export const useEmployees = (siteId: string) =>
  useQuery({
    queryKey: soKeys.employees(siteId),
    queryFn: () => fetchEmployees(siteId),
    staleTime: SLOW_STALE_MS,
  });
export const useTeams = (siteId: string) =>
  useQuery({
    queryKey: soKeys.teams(siteId),
    queryFn: () => fetchTeams(siteId),
    staleTime: SLOW_STALE_MS,
  });
export const useStaff = () =>
  useQuery({ queryKey: soKeys.staff, queryFn: fetchStaff, staleTime: SLOW_STALE_MS });
export const useCalendar = (siteId: string, from: string, to: string) =>
  useQuery({
    queryKey: soKeys.calendar(siteId, from, to),
    queryFn: () => fetchCalendar(siteId, from, to),
    staleTime: SLOW_STALE_MS,
  });
/** Recorded times for one date, indexed by worker. `live` keeps today's numbers fresh. */
export const useDay = (siteId: string, date: string, live: boolean) =>
  useQuery({
    queryKey: soKeys.days(siteId, date, date),
    queryFn: () => fetchDays(date, date, siteId),
    select: indexDays,
    refetchInterval: live ? 30000 : false,
    placeholderData: (prev) => prev,
  });
