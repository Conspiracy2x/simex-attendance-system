import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { useSiteOffice } from "./context";
import { usePayrollAccess } from "@/lib/payroll/api";

export function HistoricalAttendanceLink({
  label = "Import historical attendance",
}: { label?: string } = {}) {
  const access = usePayrollAccess();
  const { department } = useSiteOffice();
  if (department === "head_office")
    return (
      <Button asChild variant="outline">
        <Link to="/head-office" search={{ view: "attendance" }}>
          Office attendance and Excel import
        </Link>
      </Button>
    );
  if (!access.data?.capabilities.includes("import")) return null;
  return (
    <Button asChild variant="outline">
      <Link to="/site-office/salary" search={{ history: true }}>
        {label}
      </Link>
    </Button>
  );
}
