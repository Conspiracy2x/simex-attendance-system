// Keep BDT as integer poisha. The RPC boundary serializes integers as strings.
export type Money = bigint;

export function parseMoney(value: string): Money {
  const match = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error("Enter a BDT amount with at most two decimal places.");
  const [, sign, taka, poisha] = match;
  const amount = BigInt(taka!) * 100n + BigInt((poisha ?? "").padEnd(2, "0"));
  return sign === "-" ? -amount : amount;
}

export function roundRatio(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("A positive payroll divisor is required.");
  if (numerator < 0n) return -roundRatio(-numerator, denominator);
  return (numerator + denominator / 2n) / denominator;
}

export function formatMoney(amount: Money): string {
  const magnitude = amount < 0n ? -amount : amount;
  return `${amount < 0n ? "-" : ""}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}
