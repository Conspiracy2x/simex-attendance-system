type TotalDay = { minutes: number | null; overtime: number | null; earnings: bigint | null };
type TotalRow = { cells: TotalDay[]; net: string | null | undefined };

function add<T extends number | bigint>(
  sum: T | null,
  value: T | null,
  combine: (a: T, b: T) => T,
) {
  return value === null ? sum : sum === null ? value : combine(sum, value);
}
const addNumber = (a: number, b: number) => a + b;
const addMoney = (a: bigint, b: bigint) => a + b;

export function registerTotals(rows: Iterable<TotalRow>, dayCount: number) {
  const days: TotalDay[] = Array.from({ length: dayCount }, () => ({
    minutes: null,
    overtime: null,
    earnings: null,
  }));
  let minutes: number | null = null;
  let overtime: number | null = null;
  let earnings: bigint | null = null;
  let net: bigint | null = null;
  for (const row of rows) {
    if (row.net != null && /^-?\d+$/.test(row.net)) net = add(net, BigInt(row.net), addMoney);
    for (let i = 0; i < dayCount; i++) {
      const source = row.cells[i];
      const target = days[i]!;
      if (!source) continue;
      target.minutes = add(target.minutes, source.minutes, addNumber);
      target.overtime = add(target.overtime, source.overtime, addNumber);
      target.earnings = add(target.earnings, source.earnings, addMoney);
      minutes = add(minutes, source.minutes, addNumber);
      overtime = add(overtime, source.overtime, addNumber);
      earnings = add(earnings, source.earnings, addMoney);
    }
  }
  return { days, minutes, overtime, earnings, net };
}
