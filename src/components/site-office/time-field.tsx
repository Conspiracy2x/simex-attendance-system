import { formatClockText, toMinutes } from "@/lib/attendance-rules";
import { cn } from "@/lib/utils";
import { inputClass } from "./ui";

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const pad = (n: number) => String(n).padStart(2, "0");

/** A 12-hour time picker (hour, minute, AM/PM). The value stays a stored "HH:MM" time. */
export function TimeField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const total = toMinutes(value);
  const h24 = Math.floor(total / 60) % 24;
  const minute = total % 60;
  const pm = h24 >= 12;
  const set = (hour12: number, m: number, isPm: boolean) =>
    onChange(`${pad((hour12 % 12) + (isPm ? 12 : 0))}:${pad(m)}`);
  const hour12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const select = cn(inputClass, "px-2");
  return (
    <div
      role="group"
      aria-label={`${label}: ${formatClockText(value)}`}
      className="grid grid-cols-3 gap-2"
    >
      <select
        id={id}
        aria-label={`${label} hour`}
        className={select}
        value={hour12}
        onChange={(e) => set(Number(e.target.value), minute, pm)}
      >
        {HOURS.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label} minute`}
        className={select}
        value={minute}
        onChange={(e) => set(hour12, Number(e.target.value), pm)}
      >
        {Array.from({ length: 60 }, (_, m) => (
          <option key={m} value={m}>
            {pad(m)}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label} AM or PM`}
        className={select}
        value={pm ? "PM" : "AM"}
        onChange={(e) => set(hour12, minute, e.target.value === "PM")}
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}
