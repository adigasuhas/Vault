"use client";

import { shiftMonth } from "@/lib/dates";
import { cn } from "@/lib/utils";

/** Every month, or only the months picked (YYYY-MM). */
export type RepeatValue = { mode: "MONTHLY" } | { mode: "MONTHS"; months: string[] };

const name = (m: string, style: "short" | "long" = "short") => new Date(`${m}-01T00:00:00Z`).toLocaleString("en-GB", { month: style, timeZone: "UTC" });

/** "December", "December and March", "December, February and March". */
export function monthsText(months: string[], from: string) {
  const sorted = [...months].sort();
  const label = (m: string) => `${name(m, "long")}${m.slice(0, 4) !== from.slice(0, 4) ? ` ${m.slice(0, 4)}` : ""}`;
  const parts = sorted.map(label);
  return parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Which months a budget line appears in, from `month` (always included). */
export function RepeatPicker({ month, value, onChange }: { month: string; value: RepeatValue; onChange: (v: RepeatValue) => void }) {
  const window = Array.from({ length: 12 }, (_, i) => shiftMonth(month, i));
  const picked = value.mode === "MONTHS" ? new Set([month, ...value.months]) : new Set(window);
  const toggle = (m: string) => {
    const next = new Set(picked);
    if (next.has(m)) next.delete(m);
    else next.add(m);
    onChange({ mode: "MONTHS", months: [...next].sort() });
  };
  return (
    <fieldset className="space-y-2.5">
      <legend className="text-sm font-medium">Appears in</legend>
      <div role="radiogroup" aria-label="Appears in" className="inline-flex rounded-lg bg-muted p-0.5 text-sm">
        {(["MONTHLY", "MONTHS"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={value.mode === m}
            onClick={() => onChange(m === "MONTHLY" ? { mode: "MONTHLY" } : { mode: "MONTHS", months: value.mode === "MONTHS" ? value.months : [month] })}
            className={cn("h-8 cursor-pointer rounded-md px-3 transition-colors", value.mode === m ? "bg-card font-medium shadow-card" : "text-muted-foreground hover:text-foreground")}
          >
            {m === "MONTHLY" ? "Every month" : "Only some months"}
          </button>
        ))}
      </div>
      {value.mode === "MONTHS" && (
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
          {window.map((m, i) => {
            const on = picked.has(m);
            const locked = m === month;
            const newYear = i > 0 && m.endsWith("-01");
            return (
              <button
                key={m}
                type="button"
                aria-pressed={on}
                disabled={locked}
                title={locked ? "The month you're editing always keeps its line" : undefined}
                onClick={() => toggle(m)}
                className={cn(
                  "flex h-11 cursor-pointer flex-col items-center justify-center rounded-lg border text-xs leading-tight transition-colors disabled:cursor-default",
                  on ? "border-foreground/40 bg-card font-medium text-foreground shadow-card" : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {name(m)}
                {(i === 0 || newYear) && <span className="text-[10px] font-normal text-muted-foreground">{m.slice(0, 4)}</span>}
              </button>
            );
          })}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {value.mode === "MONTHLY"
          ? `Every month from ${name(month, "long")}, until you change it.`
          : picked.size === 1
            ? `Only in ${name(month, "long")}. Later months won't have it.`
            : `Only in ${monthsText([...picked], month)}.`}{" "}
        Funding is chosen each month.
      </p>
    </fieldset>
  );
}
