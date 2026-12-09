import { parseMoney } from "./money";

export function rupees(value: string) {
  const amount = parseMoney(value);
  if (amount < 0n) throw new Error("Enter a nonnegative amount.");
  return amount.toString();
}

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export function quantity(data: FormData, name: string, multiplier = 1) {
  const amount = Number(field(data, name)) * multiplier;
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw new Error("Enter valid working hours or days.");
  return amount;
}
