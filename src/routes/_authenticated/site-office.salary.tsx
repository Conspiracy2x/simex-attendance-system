import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { useSiteOffice } from "@/components/site-office/context";
import { PayrollWorkspace } from "@/components/site-office/payroll-workspace";

export const Route = createFileRoute("/_authenticated/site-office/salary")({
  validateSearch: z.object({ employee: z.uuid().optional() }),
  component: SalaryRoute,
});

function SalaryRoute() {
  const { employee } = Route.useSearch();
  const { site } = useSiteOffice();
  return (
    <PayrollWorkspace
      key={`${site?.id ?? ""}/${employee ?? ""}`}
      {...(employee ? { initialEmployee: employee } : {})}
    />
  );
}
