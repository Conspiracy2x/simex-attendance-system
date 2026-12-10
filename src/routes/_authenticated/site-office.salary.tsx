import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { useSiteOffice } from "@/components/site-office/context";
import { PayrollWorkspace } from "@/components/site-office/payroll-workspace";

export const Route = createFileRoute("/_authenticated/site-office/salary")({
  validateSearch: z.object({ employee: z.uuid().optional(), month: z.iso.date().optional() }),
  component: SalaryRoute,
});

function SalaryRoute() {
  const { employee, month } = Route.useSearch();
  const { site } = useSiteOffice();
  return (
    <PayrollWorkspace
      key={`${site?.id ?? ""}/${employee ?? ""}/${month ?? ""}`}
      {...(employee ? { initialEmployee: employee } : {})}
      {...(month ? { initialMonth: month.slice(0, 7) } : {})}
    />
  );
}
