import { useQuery } from "@tanstack/react-query";

import { useSiteOffice } from "@/components/site-office/context";
import { supabase } from "@/integrations/supabase/client";
import { withPayroll } from "@/integrations/supabase/payroll-database";

export function useManualAttendanceAccess(site: string) {
  const { access } = useSiteOffice();
  return useQuery({
    queryKey: ["manual-attendance-access", access.userId, access.accessRevision, site],
    enabled: !!access.userId && !!site,
    queryFn: async () => {
      const { data, error } = await withPayroll(supabase).rpc("manual_attendance_permission", {
        p_site: site,
      });
      if (error) throw error;
      return (data as { allowed: boolean }).allowed === true;
    },
    retry: false,
    refetchInterval: 30_000,
  });
}

export const MANUAL_ATTENDANCE_RESTRICTION =
  "You need Manual Attendance permission for this work location. Ask a Developer to grant access.";
