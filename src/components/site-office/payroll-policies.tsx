import { useId, useState, type ReactNode } from "react";

import type { Json } from "@/integrations/supabase/types";
import { formatDate } from "@/lib/attendance-rules";
import { field } from "@/lib/payroll/form-values";
import { formatMoney } from "@/lib/payroll/money";
import {
  OVERTIME_ELIGIBILITY,
  OVERTIME_METHODS,
  overtimeExample,
  payrollPolicyDraft,
  policySaveMessage,
  type SavedPayrollPolicy,
} from "@/lib/payroll/policy-settings";
import { Control, PayrollForm } from "./payroll-forms";

type Save = (operation: string, payload: Record<string, Json>) => Promise<void>;

function PolicyCheckbox({
  name,
  label,
  description,
  checked,
  required,
}: {
  name: string;
  label: string;
  description: string;
  checked?: boolean;
  required?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid gap-1">
      <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          name={name}
          defaultChecked={checked}
          required={required}
          aria-describedby={id}
        />
        {label}
      </label>
      <p id={id} className="pl-5 text-sm text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

function PolicyDraft({ policies, submit }: { policies: SavedPayrollPolicy[]; submit: Save }) {
  const [values, setValues] = useState<FormData>();
  const method = values ? field(values, "method") : "";
  const rate = values ? field(values, method) : "";
  const example = overtimeExample(method, rate);

  return (
    <PayrollForm
      title="Create a new payroll policy"
      button="Save draft policy"
      onValues={setValues}
      submit={async (data) => {
        const payload = payrollPolicyDraft(
          data,
          new Set(policies.map((policy) => policy.effective_from)),
        );
        try {
          await submit("policy", payload);
        } catch (error) {
          throw new Error(policySaveMessage(error, "save"), { cause: error });
        }
      }}
    >
      <p className="text-sm text-muted-foreground sm:col-span-2">
        Save your settings as a draft. Confirm the draft after management approves it.
      </p>
      <Control
        label="Effective date"
        name="date"
        type="date"
        hint="The first day this version covers. Each site can have one policy starting on a given date."
      />
      <Control
        label="Which hours qualify for overtime?"
        name="eligibility"
        options={OVERTIME_ELIGIBILITY}
        hint="The site threshold uses time eligible under attendance rules. Approved overtime minutes uses hours approved in the Overtime screen, up to the time worked."
      />
      <fieldset className="grid min-w-0 gap-3 rounded-md border p-3 sm:col-span-2 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">Overtime pay</legend>
        <Control
          label="Overtime calculation method"
          name="method"
          options={OVERTIME_METHODS}
          hint="Use a multiplier to base overtime on each employee’s regular hourly rate, or set a fixed amount per overtime hour."
        />
        {method === "multiplier" && (
          <Control
            name="multiplier"
            label="Overtime multiplier"
            inputMode="decimal"
            hint="Enter a multiplier such as 1.5. Use a value between 0.0001 and 10, with up to four decimal places."
          />
        )}
        {method === "fixed" && (
          <Control
            name="fixed"
            label="Fixed overtime rate (BDT per hour)"
            inputMode="decimal"
            hint="Enter the amount in BDT, with up to two decimal places. A rate of 0 pays BDT 0 for overtime under this site policy."
          />
        )}
        <div className="rounded-md bg-muted p-3 text-sm sm:col-span-2" aria-live="polite">
          <p className="font-medium">Example for 2 overtime hours</p>
          <p>
            {example ??
              (method
                ? "Enter a valid rate to see the amount."
                : "Choose a calculation method to see an example.")}
          </p>
          <p className="mt-1 text-muted-foreground">
            The example uses the site policy. An overtime rate set on an employee’s salary takes
            precedence.
          </p>
        </div>
      </fieldset>
      <fieldset className="grid min-w-0 gap-3 rounded-md border p-3 sm:col-span-2 sm:grid-cols-2">
        <legend className="px-1 text-sm font-semibold">What payroll should include</legend>
        <PolicyCheckbox
          name="approval"
          label="Require overtime approval"
          checked
          description="Flag eligible overtime for review and pay only approved minutes. The approved-minutes option still pays only approved minutes when this box is off."
        />
        <PolicyCheckbox
          name="additional"
          label="Pay other extra hours at the regular rate"
          description="Include extra time that is outside payable overtime in the regular earnings calculation."
        />
        <PolicyCheckbox
          name="leave"
          label="Pay approved paid leave"
          description="Include approved paid leave in regular earnings, including half days where recorded."
        />
        <PolicyCheckbox
          name="holidays"
          label="Pay holidays"
          description="Include site holidays in regular earnings under the employee’s salary calculation method."
        />
      </fieldset>
    </PayrollForm>
  );
}

function PolicyDetails({ policy, children }: { policy: SavedPayrollPolicy; children?: ReactNode }) {
  const fixed = policy.overtime_fixed;
  const rate =
    fixed === null
      ? `${(policy.overtime_bps ?? 0) / 10_000}× the regular hourly rate`
      : `BDT ${formatMoney(BigInt(fixed))} per overtime hour`;
  const status = policy.confirmed_at ? "Confirmed" : "Draft";
  const rules = [
    ["Overtime rate", rate],
    [
      "Eligible hours",
      OVERTIME_ELIGIBILITY.find(({ value }) => value === policy.overtime_basis)?.label,
    ],
    ["Flag overtime that needs approval", policy.approval_required ? "On" : "Off"],
    ["Pay approved paid leave", policy.pay_leave ? "Yes" : "No"],
    ["Pay holidays", policy.pay_holidays ? "Yes" : "No"],
    ["Pay other extra hours at the regular rate", policy.pay_additional ? "Yes" : "No"],
  ];
  return (
    <details className="rounded-lg border bg-card p-3">
      <summary className="min-h-10 cursor-pointer py-2 text-sm">
        <span className="font-medium">From {formatDate(policy.effective_from)}</span>
        <span className="mx-2 rounded-full border px-2 py-0.5 text-xs">{status}</span>
        <span className="text-muted-foreground">{rate}</span>
      </summary>
      <dl className="mb-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {rules.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </details>
  );
}

export function PayrollPolicies({
  policies,
  loading,
  failed,
  canEdit,
  canApprove,
  submit,
}: {
  policies: SavedPayrollPolicy[];
  loading: boolean;
  failed: boolean;
  canEdit: boolean;
  canApprove: boolean;
  submit: Save;
}) {
  return (
    <section className="grid gap-3" aria-label="Payroll policies">
      <div>
        <h2 className="font-semibold">Payroll policies</h2>
        <p className="text-sm text-muted-foreground">
          Each workday uses the most recent policy starting on or before that date. A draft covering
          that day needs management confirmation before payroll can be approved.
        </p>
      </div>
      {canEdit && !loading && !failed && <PolicyDraft submit={submit} policies={policies} />}
      <h3 className="text-sm font-semibold">Policy history</h3>
      {loading && (
        <p role="status" className="text-sm">
          Loading payroll policies…
        </p>
      )}
      {!loading && !failed && !policies.length && (
        <p className="text-sm text-muted-foreground">
          No payroll policies have been created for this site.
        </p>
      )}
      {policies.map((policy) => (
        <PolicyDetails key={policy.id} policy={policy}>
          {!policy.confirmed_at && canEdit && canApprove && (
            <PayrollForm
              title="Review and confirm this draft"
              button="Confirm policy"
              submit={async (data) => {
                if (!data.has("management")) throw new Error("Confirm management approval first.");
                try {
                  await submit("policy", { id: policy.id });
                } catch (error) {
                  throw new Error(policySaveMessage(error, "confirm"), { cause: error });
                }
              }}
            >
              <div className="sm:col-span-2">
                <PolicyCheckbox
                  name="management"
                  label="Management has approved these settings"
                  description="Confirm only after management has reviewed this policy and its overtime rules."
                  required
                />
              </div>
            </PayrollForm>
          )}
        </PolicyDetails>
      ))}
    </section>
  );
}
