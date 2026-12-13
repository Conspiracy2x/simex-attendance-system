import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { Json } from "@/integrations/supabase/types";
import { CAPABILITIES } from "@/lib/payroll/api";
import { PAYROLL_CATEGORIES, PAYROLL_METHODS } from "@/lib/payroll/calculation";
import { field, quantity, rupees } from "@/lib/payroll/form-values";
import { formatMoney, roundRatio } from "@/lib/payroll/money";
import { salaryMethodName, type SalaryRevision } from "@/lib/payroll/presentation";
import { inputClass } from "./ui";

export function Control({
  label,
  name,
  type = "text",
  options,
  required = true,
  initial,
  step,
  inputMode,
  hint,
}: {
  label: string;
  name: string;
  type?: string;
  options?: readonly (string | { value: string; label: string })[];
  required?: boolean;
  initial?: string | undefined;
  step?: string;
  inputMode?: "decimal" | "numeric";
  hint?: string;
}) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      <span>
        {label}
        {!required && <small className="ml-1 font-normal text-muted-foreground">(optional)</small>}
      </span>
      {options ? (
        <select name={name} className={inputClass} required={required} defaultValue={initial ?? ""}>
          <option value="">{required ? "Select" : "None"}</option>
          {options.map((item) => {
            const value = typeof item === "string" ? item : item.value;
            return (
              <option key={value} value={value}>
                {typeof item === "string" ? item : item.label}
              </option>
            );
          })}
        </select>
      ) : (
        <input
          className={inputClass}
          type={type}
          inputMode={inputMode}
          name={name}
          required={required}
          {...(initial === undefined ? {} : { defaultValue: initial })}
          {...(step === undefined ? {} : { step })}
        />
      )}
      {hint && <small className="font-normal text-muted-foreground">{hint}</small>}
    </label>
  );
}

export function PayrollForm({
  title,
  children,
  submit,
  button = "Save",
  open,
  onValues,
  inline = false,
}: {
  title: string;
  children: ReactNode;
  submit: (data: FormData) => Promise<void>;
  button?: string;
  open?: boolean;
  onValues?: (data: FormData) => void;
  inline?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await submit(new FormData(form));
      form.reset();
      onValues?.(new FormData(form));
      setFailed(false);
      setMessage("Saved.");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Unable to save payroll changes.");
    } finally {
      setBusy(false);
    }
  };
  const form = (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => void save(event)}
      onChange={onValues ? (event) => onValues(new FormData(event.currentTarget)) : undefined}
    >
      {children}
      <div className="space-y-2 sm:col-span-2">
        <Button disabled={busy} type="submit">
          {busy ? "Saving…" : button}
        </Button>
        {message && (
          <p
            role={failed ? "alert" : "status"}
            className={failed ? "text-sm text-destructive" : "text-sm"}
          >
            {message}
          </p>
        )}
      </div>
    </form>
  );
  return inline ? (
    <section aria-label={title}>{form}</section>
  ) : (
    <details open={open} className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer py-1 font-medium">{title}</summary>
      {form}
    </details>
  );
}

export function PayrollActionDialog({
  title,
  description,
  button = "Save",
  startOpen = false,
  children,
  submit,
}: {
  title: string;
  description: string;
  button?: string;
  startOpen?: boolean;
  children: ReactNode;
  submit: (data: FormData, requestId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(startOpen);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const key = useRef<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!lock.current) setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <form
          className="grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (lock.current) return;
            const values = new FormData(event.currentTarget);
            lock.current = true;
            setBusy(true);
            setMessage("");
            key.current ??= crypto.randomUUID();
            try {
              await submit(values, key.current);
              key.current = null;
              setOpen(false);
              setMessage("Saved.");
            } catch (error) {
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Unable to save. Check the information and retry.",
              );
            } finally {
              lock.current = false;
              setBusy(false);
            }
          }}
        >
          {children}
          {message && (
            <p className="text-sm text-destructive" role="alert">
              {message}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : button}
            </Button>
          </div>
        </form>
      </DialogContent>
      {!open && message === "Saved." && (
        <span className="sr-only" role="status">
          {title} saved.
        </span>
      )}
    </Dialog>
  );
}

type Save = (operation: string, payload: Record<string, Json>) => Promise<void>;
const optionalMoney = (data: FormData, key: string) =>
  field(data, key) ? rupees(field(data, key)) : null;

export function StructureForm({
  employeeId,
  submit,
  revision,
  focused = false,
}: {
  employeeId: string;
  submit: Save;
  revision?: SalaryRevision | undefined;
  focused?: boolean;
}) {
  const groupId = useId();
  const initialMoney = (value?: string | null) =>
    value == null ? undefined : formatMoney(BigInt(value));
  const initialHours = (value?: number) => (value == null ? undefined : String(value / 60));
  const [values, setValues] = useState<FormData | null>(() => {
    if (!revision) return null;
    const data = new FormData();
    for (const [key, value] of Object.entries({
      method: revision.method,
      basic: initialMoney(revision.monthly_basic),
      hours: initialHours(revision.monthly_minutes),
      days: revision.salary_days?.toString(),
      hourly: initialMoney(revision.hourly_rate),
      daily: initialMoney(revision.daily_rate),
    })) {
      if (value !== undefined) data.set(key, value);
    }
    return data;
  });
  const recurring = (name: string) =>
    revision?.allowances?.find(({ id }) => id.toLowerCase() === name.toLowerCase());
  const method = values ? field(values, "method") : (revision?.method ?? "");
  let preview: { hourly: string; daily: string; monthly: string } | null = null;
  if (values && field(values, "basic")) {
    try {
      const basic = BigInt(rupees(field(values, "basic")));
      const minutes = BigInt(quantity(values, "hours", 60));
      const days = BigInt(quantity(values, "days"));
      const hourly = field(values, "hourly")
        ? BigInt(rupees(field(values, "hourly")))
        : roundRatio(basic * 60n, minutes);
      const daily = field(values, "daily")
        ? BigInt(rupees(field(values, "daily")))
        : roundRatio(basic, days);
      preview = {
        monthly: formatMoney(basic),
        hourly: formatMoney(hourly),
        daily: formatMoney(daily),
      };
    } catch {
      // Wait for valid inputs before showing a calculated rate.
    }
  }
  return (
    <PayrollForm
      title="Set up or revise salary"
      inline={focused}
      button="Save salary details"
      onValues={setValues}
      submit={(data) =>
        submit("structure", {
          employeeId,
          category: field(data, "category"),
          method: field(data, "method"),
          customBasis: field(data, "basis") || null,
          effectiveFrom: field(data, "date"),
          monthlyBasic: rupees(field(data, "basic")),
          monthlyMinutes: quantity(data, "hours", 60),
          salaryDays: quantity(data, "days"),
          standardDailyMinutes: quantity(data, "dailyHours", 60),
          hourlyRate: optionalMoney(data, "hourly"),
          dailyRate: optionalMoney(data, "daily"),
          overtimeRate: optionalMoney(data, "overtime"),
          allowances: [
            ...(revision?.allowances ?? []).filter(
              ({ id }) => !["food", "mobile", "other"].includes(id.toLowerCase()),
            ),
            ...["Food", "Mobile", "Other"].flatMap((name) => {
              const amount = optionalMoney(data, name);
              return amount === null
                ? []
                : [
                    {
                      id: recurring(name)?.id ?? name,
                      basis: field(data, `${name}-basis`),
                      amount,
                    },
                  ];
            }),
          ],
        })
      }
    >
      <p className="text-sm text-muted-foreground sm:col-span-2">
        Enter the employee’s agreed salary and standard working time. A salary change starts on its
        effective date and keeps earlier revisions in history.
      </p>
      <Control
        label="Salary category"
        name="category"
        options={PAYROLL_CATEGORIES}
        initial={revision?.category}
      />
      <Control
        label="How is this employee paid?"
        name="method"
        initial={revision?.method}
        options={PAYROLL_METHODS.map((value) => ({ value, label: salaryMethodName(value) }))}
      />
      {method === "custom" && (
        <Control
          label="Custom calculation basis"
          name="basis"
          initial={revision?.custom_basis ?? undefined}
          options={["monthly", "hourly", "daily"]}
        />
      )}
      <Control
        label="New effective date"
        name="date"
        type="date"
        hint={
          revision
            ? `Current revision began ${revision.effective_from}. Choose the start date of this revision.`
            : "Choose the day this structure begins."
        }
      />
      <Control
        label="Monthly basic salary (BDT)"
        name="basic"
        initial={initialMoney(revision?.monthly_basic)}
        hint="The agreed basic amount before overtime, extras or deductions."
      />
      <Control
        label="Standard monthly hours"
        name="hours"
        initial={initialHours(revision?.monthly_minutes)}
        type="number"
        step="any"
        hint="Use the agreed monthly hours to calculate an hourly rate."
      />
      <Control
        label="Standard monthly working days"
        name="days"
        initial={revision?.salary_days?.toString()}
        type="number"
        hint="Use the agreed number of working days to calculate a daily rate."
      />
      <Control
        label="Standard daily hours"
        name="dailyHours"
        type="number"
        step="any"
        initial={initialHours(revision?.standard_daily_minutes ?? revision?.daily_minutes)}
      />
      <div
        className="rounded-lg border bg-muted/30 p-3 text-sm sm:col-span-2"
        aria-live="polite"
        aria-labelledby={groupId}
      >
        <p className="font-medium" id={groupId}>
          Rate preview
        </p>
        <p className="mt-1 text-muted-foreground">
          {preview
            ? `BDT ${preview.monthly} monthly basic · BDT ${preview.hourly} per hour (${values && field(values, "hourly") ? "override" : "derived"}) · BDT ${preview.daily} per day (${values && field(values, "daily") ? "override" : "derived"})`
            : "Enter basic salary, monthly hours and working days to see the calculated rates."}
        </p>
        <p className="mt-1 text-muted-foreground">
          Monthly pay is calculated from attendance, the approved policy and any adjustments.
        </p>
      </div>
      <details className="rounded-lg border p-3 sm:col-span-2">
        <summary className="cursor-pointer text-sm font-medium">
          Custom rates and recurring allowances
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Control
            label="Custom hourly rate (BDT)"
            name="hourly"
            initial={initialMoney(revision?.hourly_rate)}
            required={false}
            hint="Leave blank to calculate it from monthly basic salary."
          />
          <Control
            label="Custom daily rate (BDT)"
            name="daily"
            initial={initialMoney(revision?.daily_rate)}
            required={false}
            hint="Leave blank to calculate it from monthly basic salary."
          />
          <Control
            label="Custom overtime rate (BDT/hour)"
            name="overtime"
            initial={initialMoney(revision?.overtime_rate)}
            required={false}
            hint="Leave blank to use the site’s approved overtime policy."
          />
          {["Food", "Mobile", "Other"].map((name) => (
            <div key={name} className="grid gap-2">
              <Control
                label={`${name} allowance (BDT)`}
                name={name}
                required={false}
                initial={initialMoney(recurring(name)?.amount?.toString())}
              />
              <Control
                label={`How to pay the ${name.toLowerCase()} allowance`}
                name={`${name}-basis`}
                options={[
                  { value: "monthly", label: "Monthly" },
                  { value: "daily", label: "Per day worked" },
                  { value: "prorated", label: "In proportion to work" },
                ]}
                initial={recurring(name)?.basis ?? "monthly"}
              />
            </div>
          ))}
        </div>
      </details>
    </PayrollForm>
  );
}

export function GrantForm({
  staff,
  submit,
}: {
  staff: { user_id: string; full_name: string }[];
  submit: Save;
}) {
  return (
    <PayrollForm
      title="Manage salary access"
      submit={(data) =>
        submit("grant", {
          userId: field(data, "user"),
          capability: field(data, "capability"),
          enabled: field(data, "action") === "grant",
        })
      }
    >
      <Control
        label="Staff account"
        name="user"
        options={staff.map((person) => ({ value: person.user_id, label: person.full_name }))}
      />
      <Control label="Capability" name="capability" options={CAPABILITIES} />
      <Control label="Action" name="action" options={["grant", "revoke"]} />
      <p className="text-sm text-muted-foreground">
        Grant view along with any other capability. Staff also need access to this site.
      </p>
    </PayrollForm>
  );
}
