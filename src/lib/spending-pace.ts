import { db } from "@/lib/db";
import { addDaysUTC, monthKey, monthRange, shiftMonth } from "@/lib/dates";
import { createFxConverter } from "@/lib/fx";
import { loadOccurrences, userToday } from "@/lib/schedules";
import { ensureMonthPlan } from "@/lib/budget";
import { budgetGroups, rootOf } from "@/lib/budget-tree";
import { combine, paceOf, type Pace, type PaceExpense } from "@/lib/pace";

export interface PaceRow extends Pace {
  id: string;
  name: string;
  color: string | null;
  /** The month's budget, less the scheduled bills it also has to cover. */
  limit: number | null;
  /** Scheduled bills taken off the budget to get `limit`. */
  bills: number;
}

export interface SpendingPace {
  month: string;
  currency: string;
  daysInMonth: number;
  /** Day of the month, or null for a month that's over. */
  today: number | null;
  all: PaceRow;
  /** One per top-level category, subcategories included. Highest first. */
  categories: PaceRow[];
  /** Currencies with no exchange rate, counted 1:1. */
  missingRates: string[];
}

/**
 * The month's spending pace, per top-level category and altogether, from the
 * expenses logged in Expenses. Scheduled bills and EMIs aren't part of it:
 * daily choices don't change them. Amounts are in the primary currency.
 * Null when there's nothing to show (a month that hasn't started, or no
 * spending this month or last).
 */
export async function spendingPace(userId: string, month: string): Promise<SpendingPace | null> {
  const now = await userToday(userId);
  const current = monthKey(now);
  if (month > current) return null;
  const { start, end } = monthRange(month);
  const before = monthRange(shiftMonth(month, -1));
  const days = (r: { start: Date; end: Date }) => Math.round((r.end.getTime() - r.start.getTime()) / 86_400_000);
  const daysInMonth = days({ start, end });
  const lastDays = days(before);
  const today = month === current ? now.getUTCDate() : null;

  const plan = await ensureMonthPlan(userId, month);
  const [user, expenses, categories, allocations, bills] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { baseCurrency: true } }),
    db.expense.findMany({
      where: { userId, voidedAt: null, oneTime: false, date: { gte: before.start, lt: end } },
      select: { amount: true, currency: true, date: true, pending: true, description: true, categoryId: true },
    }),
    db.category.findMany({ where: { userId }, select: { id: true, name: true, parentId: true, color: true } }),
    plan ? db.budgetCategoryAllocation.findMany({ where: { budgetPlanId: plan.id }, select: { categoryId: true, budgetAmount: true } }) : [],
    loadOccurrences(userId, start, addDaysUTC(end, -1), { direction: "PAYMENT" }),
  ]);
  const fx = await createFxConverter(userId, user.baseCurrency);
  const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
  const byId = new Map(categories.map((c) => [c.id, c]));

  const spending = new Map<string, { now: PaceExpense[]; last: PaceExpense[] }>();
  for (const e of expenses) {
    const root = rootOf(e.categoryId, parentOf);
    const s = spending.get(root) ?? { now: [], last: [] };
    const x = { day: e.date.getUTCDate(), amount: fx.convert(Number(e.amount), e.currency), label: e.description || byId.get(e.categoryId)?.name || "Expense", planned: e.pending };
    if (e.date >= start) s.now.push(x);
    else if (!e.pending) s.last.push(x);
    spending.set(root, s);
  }

  const billsIn = new Map<string, number>();
  for (const o of bills) {
    if (!o.categoryId || o.status === "SKIPPED" || o.status === "REVERSED") continue;
    const root = rootOf(o.categoryId, parentOf);
    billsIn.set(root, (billsIn.get(root) ?? 0) + fx.convert(o.amount, o.currency));
  }
  const budgets = new Map(
    budgetGroups(allocations.map((a) => ({ categoryId: a.categoryId, amount: Number(a.budgetAmount) })), categories).map((g) => [g.rootId, fx.convert(g.total, plan!.currency)])
  );

  const rows: PaceRow[] = [];
  for (const [id, s] of spending) {
    const pace = paceOf({ expenses: s.now, last: s.last, daysInMonth, lastDays, today });
    // Spent on last month only, with nothing to expect this month: not shown.
    if (!s.now.length && !pace.projected) continue;
    const due = billsIn.get(id) ?? 0;
    const limit = (budgets.get(id) ?? 0) - due;
    rows.push({ ...pace, id, name: byId.get(id)?.name ?? "Uncategorised", color: byId.get(id)?.color ?? null, limit: limit > 0 ? limit : null, bills: due });
  }
  const all = combine(rows);
  if (!all) return null;
  rows.sort((a, b) => (b.projected ?? b.spent) - (a.projected ?? a.spent));
  // Last month in full: categories with nothing this month still count in it.
  const lastAll = paceOf({ expenses: [], last: [...spending.values()].flatMap((s) => s.last), daysInMonth, lastDays, today });
  // A total is only fair to compare when every category in it has a budget.
  const everyBudget = rows.every((r) => r.limit != null);
  return {
    month,
    currency: user.baseCurrency,
    daysInMonth,
    today,
    all: {
      ...all,
      last: lastAll.last,
      lastTotal: lastAll.lastTotal,
      id: "ALL",
      name: "All spending",
      color: null,
      limit: everyBudget ? rows.reduce((t, r) => t + r.limit!, 0) : null,
      bills: rows.reduce((t, r) => t + r.bills, 0),
    },
    categories: rows,
    missingRates: fx.missing,
  };
}
