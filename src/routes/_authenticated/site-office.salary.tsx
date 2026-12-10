import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { useSiteOffice } from "@/components/site-office/context";
import { HistoricalAttendance } from "@/components/site-office/historical-attendance";
import { PayrollWorkspace } from "@/components/site-office/payroll-workspace";

export const Route = createFileRoute("/_authenticated/site-office/salary")({
  validateSearch: z.object({
    employee: z.uuid().optional(),
    month: z.iso.date().optional(),
    history: z.boolean().optional(),
  }),
  component: SalaryRoute,
});

function SalaryRoute() {
  const { employee, month, history } = Route.useSearch();
  const { site } = useSiteOffice();
  if (history) return <HistoricalAttendance />;
  return (
    <PayrollWorkspace
      key={`${site?.id ?? ""}/${employee ?? ""}/${month ?? ""}`}
      {...(employee ? { initialEmployee: employee } : {})}
      {...(month ? { initialMonth: month.slice(0, 7) } : {})}
    />
  );
}
