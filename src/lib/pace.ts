/**
 * How fast a month's money is going, and where it lands by the last day.
 * Pure, so the API and the tests share one rule.
 *
 * "Spent ÷ days × days in the month" is wrong the moment someone logs rent on
 * the 1st, and a false alarm teaches people to ignore real ones. So:
 *
 *  - An expense that's over half of its category's spending is a one-off: it
 *    counts, but isn't repeated for the rest of the month.
 *  - A category needs spending on MIN_DAYS separate days before its own pace
 *    is carried forward. In the first EARLY_DAYS days, last month's everyday
 *    rate stands in if it had one. Otherwise only what's known is counted.
 *  - Planned expenses (logged ahead) land on their own dates.
 *  - All spending is the sum of its categories, so the figures reconcile.
 */

export const MIN_DAYS = 3;
export const EARLY_DAYS = 10;

export interface PaceExpense {
  /** Day of the month, from 1. */
  day: number;
  amount: number;
  label: string;
  /** Logged ahead of its date: not spent yet. */
  planned?: boolean;
}

export interface Pace {
  spent: number;
  planned: number;
  /** Everyday spending per day: what the projection carries forward. With no
   * pace to carry, the plain average so far. */
  perDay: number;
  /** own: this month's pace. last: last month's, too early for this one's.
   * none: not enough to go on, so only what's known is counted. */
  basis: "own" | "last" | "none";
  /** Expected total on the last day (null for a month that's over). */
  projected: number | null;
  /** Running total by day; index 0 is the start of the month. */
  actual: number[];
  /** From today (index 0) to the last day (null for a month that's over). */
  projection: number[] | null;
  /** Last month's running total by day, as long as this month. */
  last: number[];
  lastTotal: number;
  /** Counted once, not repeated. Largest first. */
  once: { label: string; amount: number }[];
}

const cents = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: { amount: number }[]) => xs.reduce((t, x) => t + x.amount, 0);

/** Splits off expenses that each outweigh everything left around them. */
export function splitOneOffs(expenses: PaceExpense[]) {
  const everyday = [...expenses].sort((a, b) => b.amount - a.amount);
  const once: PaceExpense[] = [];
  let left = sum(everyday);
  while (everyday.length && everyday[0].amount > left / 2) {
    const e = everyday.shift()!;
    once.push(e);
    left -= e.amount;
  }
  return { everyday, once };
}

function everydayRate(expenses: PaceExpense[], days: number) {
  const { everyday, once } = splitOneOffs(expenses);
  const enough = new Set(everyday.map((e) => e.day)).size >= MIN_DAYS;
  return { rate: enough ? sum(everyday) / days : null, once };
}

function running(expenses: PaceExpense[], upTo: number) {
  const out = new Array<number>(upTo + 1).fill(0);
  for (const e of expenses) if (e.day <= upTo) out[e.day] += e.amount;
  for (let d = 1; d <= upTo; d++) out[d] += out[d - 1];
  return out.map(cents);
}

/** `today` is the day of the month, or null for a month that's over. */
export function paceOf(input: { expenses: PaceExpense[]; last: PaceExpense[]; daysInMonth: number; lastDays: number; today: number | null }): Pace {
  const { daysInMonth, today } = input;
  const done = input.expenses.filter((e) => !e.planned);
  const ahead = input.expenses.filter((e) => e.planned);
  const elapsed = today ?? daysInMonth;
  const spent = sum(done);
  const planned = sum(ahead);

  const own = everydayRate(done, elapsed);
  const before = everydayRate(input.last, input.lastDays);
  const lastMonth = {
    last: running(input.last, Math.max(daysInMonth, input.lastDays)).slice(0, daysInMonth + 1),
    lastTotal: cents(sum(input.last)),
  };
  const once = own.once.map((e) => ({ label: e.label, amount: e.amount }));
  const base = { spent: cents(spent), planned: cents(planned), actual: running(done, elapsed), once, ...lastMonth };
  if (today == null) return { ...base, perDay: spent / daysInMonth, basis: "own", projected: null, projection: null };

  const basis = own.rate != null ? "own" : today <= EARLY_DAYS && before.rate != null ? "last" : "none";
  const rate = basis === "own" ? own.rate! : basis === "last" ? before.rate! : 0;
  const projection = [spent];
  for (let d = today + 1; d <= daysInMonth; d++) {
    projection.push(projection[projection.length - 1] + rate + sum(ahead.filter((e) => e.day === d)));
  }
  return {
    ...base,
    perDay: basis === "none" ? spent / elapsed : rate,
    basis,
    projection: projection.map(cents),
    projected: cents(projection[projection.length - 1]),
  };
}

/** All spending: the sum of its categories, day by day. */
export function combine(paces: Pace[]): Pace | null {
  if (!paces.length) return null;
  const add = (pick: (p: Pace) => number[]) => pick(paces[0]).map((_, i) => cents(paces.reduce((t, p) => t + pick(p)[i], 0)));
  const total = (pick: (p: Pace) => number) => cents(paces.reduce((t, p) => t + pick(p), 0));
  const over = paces[0].projected == null;
  const basis = paces.some((p) => p.basis === "own") ? "own" : paces.some((p) => p.basis === "last") ? "last" : "none";
  return {
    spent: total((p) => p.spent),
    planned: total((p) => p.planned),
    // Only paces that are carried forward add up to what the projection uses.
    perDay: paces.reduce((t, p) => t + (over || basis === "none" || p.basis !== "none" ? p.perDay : 0), 0),
    basis,
    projected: over ? null : total((p) => p.projected!),
    actual: add((p) => p.actual),
    projection: over ? null : add((p) => p.projection!),
    last: add((p) => p.last),
    lastTotal: total((p) => p.lastTotal),
    once: paces.flatMap((p) => p.once).sort((a, b) => b.amount - a.amount),
  };
}

/** The first day the running total goes past `limit`, if it does. */
export function dayOver(p: Pace, limit: number): number | null {
  const spent = p.actual.findIndex((v) => v > limit + 0.005);
  if (spent >= 0) return spent;
  const ahead = p.projection?.findIndex((v) => v > limit + 0.005) ?? -1;
  return ahead < 0 ? null : p.actual.length - 1 + ahead;
}

/** What's left per remaining day to end the month on `limit`. Null when the
 * month is over or ends today; zero or less when nothing is left. */
export function dailyAllowance(p: Pace, limit: number): number | null {
  const days = (p.projection?.length ?? 1) - 1;
  return days > 0 ? (limit - p.spent - p.planned) / days : null;
}
