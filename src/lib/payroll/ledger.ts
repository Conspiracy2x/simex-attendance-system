import { type Money } from "./money";

export function allocatePayrollExpense(
  net: Money,
  allocations:
    | { method: "fixed"; rows: readonly { projectId: string; amount: Money }[] }
    | { method: "percentage" | "hours"; rows: readonly { projectId: string; weight: number }[] },
) {
  const rows = allocations.rows;
  if (net < 0n || !rows.length || new Set(rows.map((row) => row.projectId)).size !== rows.length)
    throw new Error("Provide one allocation per project for a nonnegative amount.");
  if (allocations.method === "fixed") {
    if (
      allocations.rows.some((row) => row.amount < 0n) ||
      allocations.rows.reduce((sum, row) => sum + row.amount, 0n) !== net
    )
      throw new Error("Fixed allocations must equal the payroll amount.");
    return allocations.rows.map((row) => ({ ...row }));
  }
  const weighted = allocations.rows;
  if (weighted.some((row) => !Number.isSafeInteger(row.weight) || row.weight <= 0))
    throw new Error("Allocation weights must be positive integers.");
  const total = weighted.reduce((sum, row) => sum + BigInt(row.weight), 0n);
  if (allocations.method === "percentage" && total !== 10_000n)
    throw new Error("Project percentages must add up to 100%.");
  const shares = weighted
    .map(({ projectId, weight }) => {
      const scaled = net * BigInt(weight);
      return { projectId, amount: scaled / total, remainder: scaled % total };
    })
    .sort((a, b) =>
      a.remainder === b.remainder
        ? a.projectId.localeCompare(b.projectId)
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
  const remainder = Number(net - shares.reduce((sum, row) => sum + row.amount, 0n));
  return shares.map(({ projectId, amount }, i) => ({
    projectId,
    amount: amount + (i < remainder ? 1n : 0n),
  }));
}

export function payrollBalance(
  obligation: Money,
  entries: readonly { id: string; amount: Money }[],
) {
  const unique = new Set<string>();
  let settled = 0n;
  if (obligation < 0n) throw new Error("The original payable amount cannot be negative.");
  for (const entry of entries) {
    if (!entry.id || unique.has(entry.id) || entry.amount <= 0n)
      throw new Error("Ledger entries must have unique IDs and positive amounts.");
    unique.add(entry.id);
    settled += entry.amount;
  }
  if (settled > obligation) throw new Error("The recorded amount exceeds the balance.");
  return { settled, outstanding: obligation - settled };
}
