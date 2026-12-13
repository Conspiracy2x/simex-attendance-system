import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { canAdministerSites, type AccessState } from "@/lib/access";
import { dhakaNow } from "@/lib/attendance-rules";
import { fetchSites, soKeys, type Site } from "@/lib/site-office";

interface SiteOfficeValue {
  access: AccessState;
  isAdmin: boolean;
  sites: Site[];
  transferSites: Site[];
  department: "site_office" | "head_office";
  site: Site | null;
  setSiteId: (id: string) => void;
  onSiteChange: (guard: () => boolean) => () => void;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  now: { date: string; minutes: number; weekday: number };
  online: boolean;
}
const Ctx = createContext<SiteOfficeValue | null>(null);
const STORAGE_KEY = "simex-selected-site";

export function SiteOfficeProvider({
  access,
  department = "site_office",
  children,
}: {
  access: AccessState;
  department?: "site_office" | "head_office";
  children: ReactNode;
}) {
  const query = useQuery({
    queryKey: [...soKeys.sites, access.userId],
    queryFn: fetchSites,
    refetchOnWindowFocus: "always",
    refetchInterval: 30_000,
  });
  const selectionKey = `${STORAGE_KEY}:${access.userId}:${department}`;
  const [siteId, setSiteIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(selectionKey);
    } catch {
      return null;
    }
  });
  const [now, setNow] = useState(() => dhakaNow());
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    // Checked every few seconds so sessions switch on time, but screens only redraw when the minute changes.
    const tick = setInterval(
      () =>
        setNow((prev) => {
          const next = dhakaNow();
          return next.minutes === prev.minutes && next.date === prev.date ? prev : next;
        }),
      5000,
    );
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      clearInterval(tick);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  const siteGuard = useRef<(() => boolean) | null>(null);
  const onSiteChange = useCallback((guard: () => boolean) => {
    siteGuard.current = guard;
    return () => {
      if (siteGuard.current === guard) siteGuard.current = null;
    };
  }, []);
  const setSiteId = useCallback(
    (id: string) => {
      if (siteGuard.current && !siteGuard.current()) return;
      setSiteIdState(id);
      try {
        localStorage.setItem(selectionKey, id);
      } catch {
        /* the choice just will not be remembered */
      }
    },
    [selectionKey],
  );
  const value = useMemo<SiteOfficeValue>(() => {
    const transferSites = query.data ?? [];
    const sites = transferSites.filter(
      (location) => (location.department ?? "site_office") === department,
    );
    const usable = sites.filter((s) => s.status !== "archived");
    const site =
      usable.find((s) => s.id === siteId) ??
      usable.find((s) => s.status === "active") ??
      usable[0] ??
      null;
    return {
      access,
      isAdmin: canAdministerSites(access),
      sites,
      transferSites,
      department,
      site,
      setSiteId,
      onSiteChange,
      loading: query.isPending,
      failed: query.isError,
      retry: () => void query.refetch(),
      now,
      online,
    };
  }, [access, department, query, siteId, setSiteId, onSiteChange, now, online]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSiteOffice(): SiteOfficeValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("useSiteOffice must be used inside the Site Office");
  return value;
}
