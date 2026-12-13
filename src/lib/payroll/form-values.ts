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
  const rounded = Math.round(amount);
  if (
    !Number.isSafeInteger(rounded) ||
    rounded <= 0 ||
    Math.abs(amount - rounded) > Number.EPSILON * Math.max(1, amount) * 4
  )
    throw new Error("Enter valid working hours or days.");
  return rounded;
}
