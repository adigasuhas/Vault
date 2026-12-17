"use client";

import { useEffect, useId, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/client";
import { formatCompactMoney, formatMoney } from "@/lib/currencies";
import { monthLabel, shiftMonth } from "@/lib/dates";
import { formatDate } from "@/lib/format";
import { dailyAllowance, dayOver } from "@/lib/pace";
import type { PaceRow, SpendingPace as PaceData } from "@/lib/spending-pace";
import { tooltipStyle } from "@/lib/chart-colors";
import { cn } from "@/lib/utils";
import { ErrorState, Panel, Section, SkeletonBlock, Stat } from "@/components/app/PageHeader";

const INK = "var(--foreground)";
const OVER = "var(--negative)";
const BUDGET = "var(--brass)";
const BEFORE = "var(--muted-foreground)";

/**
 * Spending per day and where the month ends up at that pace, for everything
 * and for each category. Shown when the user asks for it. Refetched when
 * `stamp` changes (something was logged, edited or removed).
 */
export function SpendingPace({ month, stamp }: { month: string; stamp: number }) {
  /** undefined: not loaded yet. null: nothing to show. */
  const [data, setData] = useState<PaceData | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState("");
  const [retry, setRetry] = useState(0);
  const [picked, setPicked] = useState("ALL");
  const wanted = `${month}|${stamp}|${retry}`;

  useEffect(() => {
    let alive = true;
    api<{ pace: PaceData | null }>(`/api/expenses/pace?month=${month}`)
      .then((d) => {
        if (!alive) return;
        setData(d.pace);
        setError(null);
      })
      .catch((e) => alive && setError((e as Error).message))
      .finally(() => alive && setLoaded(wanted));
    return () => {
      alive = false;
    };
  }, [month, wanted]);

  const row = data ? (data.categories.find((c) => c.id === picked) ?? data.all) : null;

  return (
    <Section title="Spending pace" description={`What you log here, day by day. Scheduled bills and EMIs are left out.${data?.missingRates.length ? ` No exchange rate for ${data.missingRates.join(", ")} yet, so those count one to one.` : ""}`}>
      {error ? (
        <ErrorState message={error} onRetry={() => setRetry((n) => n + 1)} />
      ) : data === undefined ? (
        <SkeletonBlock className="h-[400px]" />
      ) : !data || !row ? (
        <Panel className="text-sm text-muted-foreground">Nothing to show for {monthLabel(month)} yet. Log an expense and its pace appears here.</Panel>
      ) : (
        <Panel padded={false} className={cn("overflow-hidden transition-opacity lg:grid lg:grid-cols-[232px_minmax(0,1fr)]", loaded !== wanted && "opacity-60")}>
          <div className="relative border-b border-border lg:border-r lg:border-b-0">
            {/* A strip to swipe on phones; on wide screens a list as tall as the chart. */}
            <ul aria-label="Show the pace of" className="flex overflow-x-auto p-2 lg:absolute lg:inset-0 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto">
              {[data.all, ...data.categories].map((r) => (
                <li key={r.id} className="shrink-0">
                  <PickRow row={r} currency={data.currency} on={r.id === row.id} onPick={() => setPicked(r.id)} />
                </li>
              ))}
            </ul>
          </div>
          <Detail data={data} row={row} />
        </Panel>
      )}
    </Section>
  );
}

const whole = (n: number, currency: string) => formatMoney(Math.round(n), currency);

function PickRow({ row, currency, on, onPick }: { row: PaceRow; currency: string; on: boolean; onPick: () => void }) {
  const end = row.projected ?? row.spent;
  const over = row.limit != null ? end - row.limit : 0;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        "block w-44 cursor-pointer rounded-lg px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:w-full",
        on ? "bg-muted" : "hover:bg-muted/50"
      )}
    >
      <span className="flex items-baseline justify-between gap-3 text-sm">
        <span className={cn("truncate", on && "font-medium")}>{row.name}</span>
        <span className="tabular-nums">{whole(end, currency)}</span>
      </span>
      <span className="mt-0.5 flex items-baseline justify-between gap-3 text-[11.5px] text-muted-foreground">
        <span className="truncate tabular-nums">{row.basis === "none" ? "No daily pace yet" : `${whole(row.perDay, currency)} a day`}</span>
        {over >= 1 && <span className="shrink-0 text-negative tabular-nums">{whole(over, currency)} over</span>}
      </span>
    </button>
  );
}

function Detail({ data, row }: { data: PaceData; row: PaceRow }) {
  const { currency, month, today, daysInMonth } = data;
  const m = (n: number) => whole(n, currency);
  const on = (day: number) => formatDate(`${month}-${String(day).padStart(2, "0")}`, { day: "numeric", month: "long" });
  const days = today ?? daysInMonth;
  const before = monthLabel(shiftMonth(month, -1)).split(" ")[0];
  const end = row.projected ?? row.spent;
  const gap = row.limit != null ? Math.round(row.limit - end) : null;
  // Spending the daily figure leaves out, so the two add up on screen.
  const oneOffs = row.basis === "own" ? row.spent - row.perDay * days : 0;
  const text = advice();

  return (
    <div className="min-w-0 p-5">
      <div className="flex flex-wrap gap-x-10 gap-y-4 sm:gap-x-14">
        {today != null && <Stat label="So far" value={m(row.spent)} hint={`${days} ${days === 1 ? "day" : "days"} in`} />}
        <Stat
          label="A day"
          value={m(row.perDay)}
          hint={row.basis === "last" ? `${before}'s pace, for now` : row.basis === "none" ? "on average" : oneOffs >= 1 ? `besides ${m(oneOffs)} of one-offs` : `over ${days} days`}
        />
        <Stat
          label={today == null ? "The month's total" : `By ${on(daysInMonth)}`}
          value={m(end)}
          hint={
            gap == null ? (
              row.planned > 0 ? `Includes ${m(row.planned)} planned` : undefined
            ) : gap < 0 ? (
              <span className="font-medium text-negative">{m(-gap)} over budget</span>
            ) : gap === 0 ? (
              "Right on budget"
            ) : (
              `${m(gap)} under budget`
            )
          }
        />
      </div>
      {text && <p className="mt-4 max-w-[64ch] text-sm">{text}</p>}
      <PaceChart data={data} row={row} before={before} />
    </div>
  );

  /** The one thing worth knowing: what it takes to stay within budget, or
   * how this compares with last month. */
  function advice() {
    if (row.limit != null && end > row.limit + 0.5) {
      const day = dayOver(row, row.limit);
      if (today == null) return day ? `The ${m(row.limit)} budget ran out on ${on(day)}.` : null;
      if (row.spent > row.limit) return `The ${m(row.limit)} budget ran out on ${on(day!)}. Anything more this month adds to it.`;
      const allowed = dailyAllowance(row, row.limit);
      const when = day ? `At this pace the ${m(row.limit)} budget runs out around ${on(day)}.` : "";
      return allowed != null && allowed >= 1 ? `${when} Keep to ${m(allowed)} a day from here and you finish within it.` : `${when} What's already planned uses up the rest.`;
    }
    const then = today == null ? row.lastTotal : (row.last[today] ?? 0);
    if (row.lastTotal < 1) return row.limit != null ? `Within the ${m(row.limit)} budget.` : null;
    const diff = Math.round(row.spent - then);
    const by = today == null ? `${before}` : `by this day in ${before}`;
    if (Math.abs(diff) < Math.max(1, then * 0.03)) return `About the same as ${by}.`;
    return `${m(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than ${by}.`;
  }
}

interface Point {
  day: number;
  actual?: number;
  projected?: number;
  last?: number;
}

/** Even, round axis steps from zero to just above `max`. */
function axis(max: number) {
  const rough = max / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n >= rough)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

/** Where a rising line from `from` to `to` crosses `limit`, as a share of its
 * height from the top: the gradient stop where ink turns red. Null when it
 * doesn't cross (or is flat, where an SVG gradient has nothing to span). */
function crossing(from: number, to: number, limit: number | null) {
  return limit == null || to - from < 0.01 || limit <= from || limit >= to ? null : (to - limit) / (to - from);
}

const PLOT = 236;

function PaceChart({ data, row, before }: { data: PaceData; row: PaceRow; before: string }) {
  const id = useId().replace(/:/g, "");
  const { currency, daysInMonth, month } = data;
  const today = data.today ?? daysInMonth;
  const ahead = row.projection != null && today < daysInMonth;
  const points: Point[] = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    return {
      day,
      actual: day <= today ? row.actual[day] : undefined,
      projected: row.projection && day >= today ? row.projection[day - today] : undefined,
      last: row.lastTotal > 0 ? row.last[day] : undefined,
    };
  });
  const end = row.projected ?? row.spent;
  const lastEnd = row.last[daysInMonth] ?? 0;
  const top = Math.max(end, lastEnd, 1);
  // A budget far above the spending would flatten everything else.
  const limit = row.limit != null && row.limit <= top * 2.5 ? row.limit : null;
  const ticks = axis(Math.max(top, limit ?? 0) * 1.03);
  const max = ticks[ticks.length - 1];

  const inkFor = (key: string, from: number, to: number) => {
    const at = crossing(from, to, limit);
    return { at, stroke: at != null ? `url(#${id}${key})` : limit != null && from >= limit ? OVER : INK };
  };
  const spent = inkFor("a", row.actual[1] ?? 0, row.spent);
  const coming = inkFor("p", row.spent, end);
  const date = (day: number) => formatDate(`${month}-${String(day).padStart(2, "0")}`, { day: "numeric", month: "short" });
  const name = (m: string) => monthLabel(m, "short").split(" ")[0];
  const thisMonth = monthLabel(month).split(" ")[0];
  const aheadLabel = row.basis === "none" ? "Spent and planned" : "At this pace";

  // The month's ends, and today in between when there's room to say so.
  const middle = ahead && today > 4 && today < daysInMonth - 3 ? today : ahead ? null : 15;
  const marks = [1, ...(middle ? [middle] : []), daysInMonth];

  // The lines are named where they end, kept apart when they finish close together.
  const apart = ((end - lastEnd) / max) * PLOT;
  const push = row.lastTotal > 0 && Math.abs(apart) < 15 ? (15 - Math.abs(apart)) / 2 : 0;
  const lift = apart >= 0 ? push : -push;
  const nameAt = (text: string, dy: number, fill: string, weight = 400) => ({ value: text, position: "right" as const, offset: 7, dy, fontSize: 11.5, fontWeight: weight, fill });

  return (
    <figure className="mt-6">
      <div style={{ height: PLOT + 34 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ left: 0, right: 36, top: 8, bottom: 0 }} title={`${row.name}: running total by day`}>
            <defs>
              {([["a", spent.at], ["p", coming.at]] as const).map(([key, at]) =>
                at == null ? null : (
                  <linearGradient key={key} id={`${id}${key}`} x1="0" x2="0" y1="0" y2="1">
                    <stop offset={at} stopColor={OVER} />
                    <stop offset={at} stopColor={INK} />
                  </linearGradient>
                )
              )}
            </defs>
            <CartesianGrid stroke="var(--border)" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="day" type="number" domain={[1, daysInMonth]} ticks={marks} tickFormatter={(d) => (ahead && d === today ? "Today" : date(Number(d)))} tickLine={false} axisLine={{ stroke: "var(--muted-foreground)", strokeOpacity: 0.5 }} fontSize={11.5} stroke="var(--muted-foreground)" tickMargin={8} interval={0} />
            <YAxis domain={[0, max]} ticks={ticks.slice(1)} interval={0} tickFormatter={(v) => formatCompactMoney(Number(v), currency)} tickLine={false} axisLine={false} fontSize={11.5} stroke="var(--muted-foreground)" width={46} />
            <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeOpacity: 0.4 }} isAnimationActive={false} content={({ active, payload }) => tip(active ? (payload?.[0]?.payload as Point | undefined) : undefined)} />
            <Line type="stepAfter" dataKey="last" stroke={BEFORE} strokeOpacity={0.55} strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} />
            {limit != null && (
              <ReferenceLine y={limit} stroke={BUDGET} strokeWidth={1} label={{ value: `${row.bills >= 1 ? "Budget after bills" : "Budget"} ${whole(limit, currency)}`, position: "insideBottomLeft", fontSize: 11.5, fill: BUDGET, stroke: "var(--card)", strokeWidth: 4, paintOrder: "stroke", offset: 6 }} />
            )}
            {ahead && <Line type="linear" dataKey="projected" stroke={coming.stroke} strokeWidth={1} dot={false} activeDot={{ r: 3, fill: INK, stroke: "none" }} isAnimationActive={false} />}
            <Line type="stepAfter" dataKey="actual" stroke={spent.stroke} strokeWidth={2.25} strokeLinejoin="miter" dot={false} activeDot={{ r: 3, fill: INK, stroke: "none" }} isAnimationActive={false} />
            {ahead && <ReferenceDot x={today} y={row.spent} r={3.5} fill={limit != null && row.spent > limit ? OVER : INK} stroke="none" />}
            <ReferenceDot x={daysInMonth} y={end} r={0} label={nameAt(name(month), -lift, "var(--foreground)", 600)} />
            {row.lastTotal > 0 && <ReferenceDot x={daysInMonth} y={lastEnd} r={0} label={nameAt(name(shiftMonth(month, -1)), lift, "var(--muted-foreground)")} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {/* Wrapped: a table ignores the 1px box that hides it and would widen the page. */}
      <div className="sr-only">
      <table>
        <caption>{row.name}: running total by day</caption>
        <thead>
          <tr><th>Day</th><th>{thisMonth}</th><th>{aheadLabel}</th><th>{before}</th></tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.day}>
              <th>{date(p.day)}</th>
              {[p.actual, p.day > today ? p.projected : undefined, p.last].map((v, i) => <td key={i}>{v == null ? "" : whole(v, currency)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </figure>
  );

  function tip(point?: Point) {
    if (!point) return null;
    const lines: [string, number | undefined][] = [
      point.actual != null ? ["Spent by then", point.actual] : [aheadLabel, point.projected],
      [before, point.last],
      ["Budget", limit ?? undefined],
    ];
    return (
      <div style={tooltipStyle} className="px-3 py-2">
        <p className="font-medium">{date(point.day)}</p>
        <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
          {lines.map(([label, v]) => v == null ? null : (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right tabular-nums">{whole(v, currency)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
}
