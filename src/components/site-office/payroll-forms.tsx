import { useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { Json } from "@/integrations/supabase/types";
import { CAPABILITIES } from "@/lib/payroll/api";
import { PAYROLL_CATEGORIES, PAYROLL_METHODS } from "@/lib/payroll/calculation";
import { field, quantity, rupees } from "@/lib/payroll/form-values";
import { formatMoney, roundRatio } from "@/lib/payroll/money";
import { salaryMethodName } from "@/lib/payroll/presentation";
import { inputClass } from "./ui";

export function Control({
  label,
  name,
  type = "text",
  options,
  required = true,
  initial,
  step,
  hint,
}: {
  label: string;
  name: string;
  type?: string;
  options?: readonly (string | { value: string; label: string })[];
  required?: boolean;
  initial?: string;
  step?: string;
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

export function Toggle({
  name,
  children,
  checked,
}: {
  name: string;
  children: ReactNode;
  checked?: boolean;
}) {
  return (
    <label className="flex min-h-10 items-center gap-2 text-sm">
      <input type="checkbox" name={name} defaultChecked={checked} />
      {children}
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
}: {
  title: string;
  children: ReactNode;
  submit: (data: FormData) => Promise<void>;
  button?: string;
  open?: boolean;
  onValues?: (data: FormData) => void;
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
  return (
    <details open={open} className="rounded-lg border bg-card p-3">
      <summary className="cursor-pointer py-1 font-medium">{title}</summary>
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
    </details>
  );
}

type Save = (operation: string, payload: Record<string, Json>) => Promise<void>;
const optionalMoney = (data: FormData, key: string) =>
  field(data, key) ? rupees(field(data, key)) : null;

export function StructureForm({ employeeId, submit }: { employeeId: string; submit: Save }) {
  const [values, setValues] = useState<FormData | null>(null);
  const method = values ? field(values, "method") : "";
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
          allowances: ["Food", "Mobile", "Other"].flatMap((name) => {
            const amount = optionalMoney(data, name);
            return amount === null
              ? []
              : [{ id: name, basis: field(data, `${name}-basis`), amount }];
          }),
        })
      }
    >
      <p className="text-sm text-muted-foreground sm:col-span-2">
        Enter the employee’s agreed salary and standard working time. A salary change starts on its
        effective date and keeps earlier revisions in history.
      </p>
      <Control label="Salary category" name="category" options={PAYROLL_CATEGORIES} />
      <Control
        label="How is this employee paid?"
        name="method"
        options={PAYROLL_METHODS.map((value) => ({ value, label: salaryMethodName(value) }))}
      />
      {method === "custom" && (
        <Control
          label="Custom calculation basis"
          name="basis"
          options={["monthly", "hourly", "daily"]}
        />
      )}
      <Control label="Effective from" name="date" type="date" />
      <Control
        label="Monthly basic salary (BDT)"
        name="basic"
        hint="The agreed basic amount before overtime, extras or deductions."
      />
      <Control
        label="Standard monthly hours"
        name="hours"
        type="number"
        step="any"
        hint="Use the agreed monthly hours to calculate an hourly rate."
      />
      <Control
        label="Standard monthly working days"
        name="days"
        type="number"
        hint="Use the agreed number of working days to calculate a daily rate."
      />
      <Control label="Standard daily hours" name="dailyHours" type="number" step="any" />
      <div className="rounded-lg border bg-muted/30 p-3 text-sm sm:col-span-2" aria-live="polite">
        <p className="font-medium">Rate preview</p>
        <p className="mt-1 text-muted-foreground">
          {preview
            ? `BDT ${preview.monthly} monthly basic · BDT ${preview.hourly} per hour · BDT ${preview.daily} per day`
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
            required={false}
            hint="Leave blank to calculate it from monthly basic salary."
          />
          <Control
            label="Custom daily rate (BDT)"
            name="daily"
            required={false}
            hint="Leave blank to calculate it from monthly basic salary."
          />
          <Control
            label="Custom overtime rate (BDT/hour)"
            name="overtime"
            required={false}
            hint="Leave blank to use the site’s approved overtime policy."
          />
          {["Food", "Mobile", "Other"].map((name) => (
            <div key={name} className="grid gap-2">
              <Control label={`${name} allowance (BDT)`} name={name} required={false} />
              <Control
                label={`How to pay the ${name.toLowerCase()} allowance`}
                name={`${name}-basis`}
                options={[
                  { value: "monthly", label: "Monthly" },
                  { value: "daily", label: "Per day worked" },
                  { value: "prorated", label: "In proportion to work" },
                ]}
                initial="monthly"
              />
            </div>
          ))}
        </div>
      </details>
    </PayrollForm>
  );
}

export function PolicyForm({ submit }: { submit: Save }) {
  return (
    <PayrollForm
      title="Draft payroll policy"
      submit={(data) =>
        submit("policy", {
          effectiveFrom: field(data, "date"),
          payLeave: data.has("leave"),
          payHolidays: data.has("holidays"),
          payAdditional: data.has("additional"),
          overtimeBasis: field(data, "eligibility"),
          approvalRequired: data.has("approval"),
          fixed: optionalMoney(data, "fixed"),
          bps: field(data, "multiplier") ? quantity(data, "multiplier", 10_000) : null,
        })
      }
    >
      <Control label="Effective from" name="date" type="date" />
      <Control
        label="Overtime eligibility"
        name="eligibility"
        options={[
          { value: "attendance_policy", label: "Site attendance threshold" },
          { value: "approved_minutes", label: "Approved minutes only" },
        ]}
      />
      <Control label="Fixed overtime rate (BDT/hour)" name="fixed" required={false} />
      <Control
        label="Overtime multiplier (enter one rate method)"
        name="multiplier"
        type="number"
        step="any"
        required={false}
      />
      <Toggle name="approval" checked>
        Require overtime approval
      </Toggle>
      <Toggle name="leave">Pay approved paid leave</Toggle>
      <Toggle name="holidays">Pay holidays</Toggle>
      <Toggle name="additional">Pay additional hours at the regular rate</Toggle>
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
