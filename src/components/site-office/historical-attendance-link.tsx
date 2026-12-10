import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { usePayrollAccess } from "@/lib/payroll/api";

export function HistoricalAttendanceLink() {
  const access = usePayrollAccess();
  if (!access.data?.capabilities.includes("import")) return null;
  return (
    <Button asChild variant="outline">
      <Link to="/site-office/salary" search={{ history: true }}>
        Import historical attendance
      </Link>
    </Button>
  );
}
