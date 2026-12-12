import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  PAYMENT_FIELDS,
  PAYMENT_METHODS,
  cleanPayment,
  paymentIssue,
  type PaymentDetails,
} from "@/lib/employee-fields";
import { employeePayment, useEmployeePaymentAccess } from "@/lib/employee-information";
import { downloadReportWorkbook } from "@/lib/report-workbook";
import { fetchStaff, friendlyError, type Employee, type Site } from "@/lib/site-office";
import { Field, inputClass } from "./ui";
import { useSiteOffice } from "./context";

export function PaymentFields({
  value,
  change,
}: {
  value: PaymentDetails;
  change: (value: PaymentDetails) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Preferred payment method" htmlFor={id}>
        <select
          id={id}
          className={inputClass}
          value={value.method ?? ""}
          onChange={(event) => change({ ...value, method: event.target.value })}
        >
          <option value="">Not set</option>
          {Object.entries(PAYMENT_METHODS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {(Object.keys(PAYMENT_FIELDS) as (keyof PaymentDetails)[])
        .filter(
          (key) =>
            key !== "method" &&
            (Boolean(value[key]) ||
              (value.method === "bkash" && key.startsWith("bkash")) ||
              (value.method === "bank" && !key.startsWith("bkash"))),
        )
        .map((key) => (
          <Field key={key} label={PAYMENT_FIELDS[key]} htmlFor={`${id}-${key}`}>
            <Input
              id={`${id}-${key}`}
              className="h-11"
              maxLength={180}
              autoComplete="off"
              inputMode={
                key === "routing" || key === "bank_number" || key === "bkash_number"
                  ? "tel"
                  : "text"
              }
              value={value[key] ?? ""}
              onChange={(event) => change({ ...value, [key]: event.target.value })}
            />
          </Field>
        ))}
    </div>
  );
}

export function EmployeePayment({ site, employee }: { site: Site; employee: Employee }) {
  const actor = useSiteOffice().access.userId;
  const access = useEmployeePaymentAccess(site.id);
  const [revealed, setRevealed] = useState<PaymentDetails | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [include, setInclude] = useState(false);
  const allowed = access.data?.allowed === true;
  const masked = useQuery({
    queryKey: ["employee-payment", actor, site.id, employee.id, "masked"],
    queryFn: () => employeePayment(site.id, "masked", employee.id),
    enabled: allowed,
    retry: false,
    gcTime: 0,
  });
  async function act(action: "reveal" | "save" | "export") {
    setBusy(true);
    try {
      if (action === "save" && revealed) {
        const payment = cleanPayment(revealed);
        const issue = paymentIssue(payment);
        if (issue) throw new Error(issue);
        await employeePayment(site.id, "save", employee.id, payment);
        setRevealed(null);
        setEditing(false);
        await masked.refetch();
        toast.success("Payment details saved.");
      } else if (action === "reveal") {
        setRevealed(await employeePayment(site.id, "reveal", employee.id));
      } else if (action === "export" && include) {
        const payment = await employeePayment(site.id, "export", employee.id);
        await downloadReportWorkbook("simex-employee-payment-instructions.xlsx", {
          title: "Confidential employee payment instructions",
          context: site.name,
          headers: ["Employee ID", "Employee", ...Object.values(PAYMENT_FIELDS)],
          rows: [
            [
              employee.employee_code,
              employee.full_name,
              ...Object.keys(PAYMENT_FIELDS).map(
                (key) => payment[key as keyof PaymentDetails] ?? "",
              ),
            ],
          ],
        });
        setInclude(false);
      }
    } catch (error) {
      setRevealed(null);
      setEditing(false);
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  if (!allowed)
    return (
      <p className="text-sm text-muted-foreground">
        {access.isPending ? "Checking payment access…" : "Payment details require separate access."}
      </p>
    );
  const values = revealed ?? masked.data;
  return (
    <div className="grid gap-4">
      {masked.isError && <p role="alert">Payment details could not be loaded.</p>}
      {editing && revealed ? (
        <PaymentFields value={revealed} change={setRevealed} />
      ) : (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {Object.entries(PAYMENT_FIELDS).map(([key, label]) => {
            const value = values?.[key as keyof PaymentDetails];
            if (!value && key !== "method") return null;
            return (
              <div className="min-w-0" key={key}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="break-words font-medium">
                  {(key === "method"
                    ? PAYMENT_METHODS[value as keyof typeof PAYMENT_METHODS]
                    : value) || "—"}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        {revealed ? (
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setRevealed(null);
              }}
            >
              Hide details
            </Button>
            {editing ? (
              <Button disabled={busy} onClick={() => void act("save")}>
                Save payment details
              </Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                Edit payment details
              </Button>
            )}
          </>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => void act("reveal")}>
            Reveal payment details
          </Button>
        )}
      </div>
      {access.data?.export && (
        <div className="grid gap-2 border-t pt-3">
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={include}
              onChange={(event) => setInclude(event.target.checked)}
            />
            Include confidential payment details in the Excel download
          </label>
          <Button
            className="justify-self-start"
            variant="outline"
            disabled={!include || busy}
            onClick={() => void act("export")}
          >
            Download payment instructions
          </Button>
        </div>
      )}
    </div>
  );
}

export function PaymentAccessSettings({ site }: { site: Site }) {
  const access = useEmployeePaymentAccess(site.id);
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState("");
  const [busy, setBusy] = useState(false);
  const enabled = open && access.data?.administer === true;
  const grants = useQuery({
    queryKey: ["employee-payment", site.id, "grants"],
    queryFn: () => employeePayment<string[]>(site.id, "grants"),
    enabled,
  });
  const staff = useQuery({
    queryKey: ["employee-payment", site.id, "staff"],
    queryFn: fetchStaff,
    enabled,
  });
  if (!access.data?.administer) return null;
  async function update(action: "grant" | "revoke", subject: string) {
    setBusy(true);
    try {
      await employeePayment(site.id, action, subject);
      await cache.invalidateQueries({ queryKey: ["employee-payment"] });
      setUser("");
      toast.success(action === "grant" ? "Payment access granted." : "Payment access removed.");
    } catch (error) {
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="rounded-lg border bg-card p-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Payment access settings</summary>
      <div className="mt-3 grid gap-3">
        <p className="text-sm text-muted-foreground">
          Grant payment access only to staff who need it at {site.name}. Payroll exports still need
          the existing export permission.
        </p>
        {(grants.isError || staff.isError) && (
          <p role="alert">Could not load the payment access list.</p>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Staff member" htmlFor="payment-access-user">
            <select
              id="payment-access-user"
              className={inputClass}
              value={user}
              onChange={(event) => setUser(event.target.value)}
            >
              <option value="">Select staff member</option>
              {(staff.data ?? [])
                .filter((person) => !grants.data?.includes(person.user_id))
                .map((person) => (
                  <option key={person.user_id} value={person.user_id}>
                    {person.full_name}
                  </option>
                ))}
            </select>
          </Field>
          <Button disabled={!user || busy} onClick={() => void update("grant", user)}>
            Grant access
          </Button>
        </div>
        {(grants.data ?? []).map((person) => (
          <div
            key={person}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2"
          >
            <span>
              {staff.data?.find((item) => item.user_id === person)?.full_name ?? "Staff account"}
            </span>
            <Button variant="outline" disabled={busy} onClick={() => void update("revoke", person)}>
              Revoke
            </Button>
          </div>
        ))}
      </div>
    </details>
  );
}
