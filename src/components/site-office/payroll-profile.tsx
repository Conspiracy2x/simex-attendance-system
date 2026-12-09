import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { requestPayroll, usePayrollScope } from "@/lib/payroll/api";
import { formatMoney } from "@/lib/payroll/money";
import { useSiteOffice } from "./context";

export function PayrollProfile({ employee, site }: { employee: string; site: string }) {
  const scope = usePayrollScope();
  const { now } = useSiteOffice();
  const result = useQuery({
    queryKey: [...scope, "profile", employee],
    queryFn: () =>
      requestPayroll<{
        structures: {
          id: string;
          category: string;
          method: string;
          effective_from: string;
          monthly_basic: string;
        }[];
        liabilities: { id: string; month: string; status: string; net: string; paid: string }[];
      }>(site, "employee", { employeeId: employee }),
    gcTime: 0,
  });
  if (result.isPending) return <p role="status">Loading salary…</p>;
  if (result.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        {result.error.message}
      </p>
    );

  const current = result.data.structures.find((revision) => revision.effective_from <= now.date);
  const money = (value: string) => `BDT ${formatMoney(BigInt(value))}`;
  return (
    <div className="grid gap-3 text-sm">
      <section className="rounded-md border p-3">
        <h3 className="font-semibold">Current salary structure</h3>
        {current ? (
          <p className="mt-1">
            {money(current.monthly_basic)} · {current.category} · {current.method} · Effective{" "}
            {current.effective_from}
          </p>
        ) : (
          <p className="mt-1 text-muted-foreground">No current salary structure.</p>
        )}
      </section>
      <section className="rounded-md border p-3">
        <h3 className="font-semibold">Monthly payroll history</h3>
        {result.data.liabilities.length ? (
          <ul className="mt-1 space-y-1">
            {result.data.liabilities.map((row) => (
              <li key={row.id}>
                {row.month.slice(0, 7)} · {row.status.replaceAll("_", " ")} · {money(row.net)}
                {row.status !== "draft" && row.status !== "historical"
                  ? ` · ${money((BigInt(row.net) - BigInt(row.paid)).toString())} outstanding`
                  : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-muted-foreground">No payroll history.</p>
        )}
      </section>
      <Button asChild variant="outline" className="justify-self-start">
        <Link to="/site-office/salary" search={{ employee }}>
          Open employee payroll
        </Link>
      </Button>
    </div>
  );
}
