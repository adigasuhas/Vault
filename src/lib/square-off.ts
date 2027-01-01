import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ValidationError, roundMoney } from "@/lib/validate";
import { audit, type Tx } from "@/lib/ledger";
import { monthKey, monthRange } from "@/lib/dates";
import { userToday } from "@/lib/schedules";

/**
 * Squaring off a month: what's left in the categories the user picks moves to
 * a kept-aside line (Savings) in the same month's budget. It's a change to
 * the plan, not a movement of money: each picked category comes down to what
 * it spent (plus what's still scheduled or planned this month), and Savings
 * goes up by the same amount, so the month's total budget doesn't change.
 * Funding the leftover had goes along with it. Undo puts everything back.
 */

/** Squaring off opens in the last week of the month, and stays open for a
 * month that's over and wasn't squared off. */
export const SQUARE_OFF_DAYS = 7;

export function squareOffOpensOn(month: string) {
  const { end } = monthRange(month);
  return new Date(end.getTime() - SQUARE_OFF_DAYS * 86_400_000);
}

export function squareOffOpen(month: string, today: Date) {
  return month < monthKey(today) || (month === monthKey(today) && today >= squareOffOpensOn(month));
}

export interface TrimLine {
  id: string;
  categoryId: string;
  amount: number;
  /** Spent in this category, plus what's still scheduled or planned for it. */
  used: number;
}

/**
 * New amounts for one group's lines so the group counts `move` less. A
 * parent's own line is the group's envelope, so it comes down first; a
 * subcategory only comes down as far as its own unused amount, and only as
 * much as the smaller envelope needs. Returns the amounts that change and
 * how much actually moved (less than `move` only if nothing more is free).
 */
export function trimGroup(lines: TrimLine[], rootId: string, move: number) {
  const own = lines.find((l) => l.categoryId === rootId);
  const children = lines.filter((l) => l.categoryId !== rootId).map((l) => ({ ...l }));
  const childSum = () => children.reduce((t, c) => t + c.amount, 0);
  const before = Math.max(own?.amount ?? 0, childSum());
  const target = roundMoney(Math.max(before - move, 0));
  const next = new Map<string, number>();
  if (own) next.set(own.id, target);
  // Subcategories give up their unused amounts, the most unused first.
  for (const c of [...children].sort((a, b) => b.amount - b.used - (a.amount - a.used))) {
    const over = childSum() - target;
    if (over <= 0.005) break;
    const free = Math.max(0, c.amount - c.used);
    const cut = Math.min(free, over);
    if (cut <= 0) continue;
    const x = children.find((y) => y.id === c.id)!;
    x.amount = roundMoney(x.amount - cut);
    next.set(c.id, x.amount);
  }
  const after = Math.max(own ? target : 0, childSum());
  return { amounts: next, moved: roundMoney(before - after) };
}

interface Snapshot {
  lines: { id: string; amount: number }[];
  funding: { allocationId: string; sourceId: string; amount: number }[];
  createdTarget: string | null;
}
export interface SquareOffRecord {
  total: number;
  target: { categoryId: string; name: string };
  moves: { categoryId: string; name: string; amount: number }[];
  before: Snapshot;
}

/** Moves what's left in `categoryIds` (top-level categories) into the
 * kept-aside category `targetId` (Savings by default). */
export async function squareOff(userId: string, month: string, categoryIds: string[], targetId?: string) {
  // Lazy: budget.ts imports this module for its view.
  const { budgetForMonth } = await import("@/lib/budget");
  const today = await userToday(userId);
  if (!squareOffOpen(month, today)) throw new ValidationError("A month can be squared off from its last week.");
  const view = await budgetForMonth(userId, month);
  const picked = view.squareOff.candidates.filter((c) => categoryIds.includes(c.categoryId));
  if (!picked.length) throw new ValidationError("Pick at least one category with money left.");

  return db.$transaction(
    async (tx: Tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"budget-funding:" + userId}))`;
      const plan = await tx.budgetPlan.findUnique({ where: { userId_month: { userId, month } } });
      if (!plan) throw new ValidationError("There's no budget for that month.");
      if (plan.squaredOffAt) throw new ValidationError("This month is already squared off. Undo it first to do it again.");

      // Where the money goes: the chosen kept-aside category, else Savings, else a new Savings.
      let target = targetId
        ? await tx.category.findFirst({ where: { id: targetId, userId, keptAside: true } })
        : ((await tx.category.findFirst({ where: { userId, keptAside: true, parentId: null, name: { equals: "Savings", mode: "insensitive" } } })) ??
          (await tx.category.findFirst({ where: { userId, keptAside: true, parentId: null }, orderBy: { sortOrder: "asc" } })));
      if (targetId && !target) throw new ValidationError("Choose a category that's money kept aside, like Savings.");
      if (target?.parentId) target = await tx.category.findUniqueOrThrow({ where: { id: target.parentId } });
      if (!target) {
        const max = await tx.category.aggregate({ where: { userId, parentId: null }, _max: { sortOrder: true } });
        target = await tx.category.create({ data: { userId, name: "Savings", keptAside: true, isSystem: true, sortOrder: (max._max.sortOrder ?? -1) + 1 } });
      }

      const lines = await tx.budgetCategoryAllocation.findMany({ where: { budgetPlanId: plan.id }, include: { funding: true } });
      const before: Snapshot = { lines: [], funding: [], createdTarget: null };
      const remember = (l: (typeof lines)[number]) => {
        if (before.lines.some((x) => x.id === l.id)) return;
        before.lines.push({ id: l.id, amount: Number(l.budgetAmount) });
        before.funding.push(...l.funding.map((f) => ({ allocationId: l.id, sourceId: f.sourceId, amount: Number(f.amount) })));
      };
      const moves: SquareOffRecord["moves"] = [];
      const freed = new Map<string, number>(); // funding freed up, by source
      for (const c of picked) {
        const group = lines.filter((l) => c.members.includes(l.categoryId));
        const { amounts, moved } = trimGroup(
          group.map((l) => ({ id: l.id, categoryId: l.categoryId, amount: Number(l.budgetAmount), used: c.usedBy[l.categoryId] ?? 0 })),
          c.categoryId,
          c.left
        );
        if (moved <= 0.005) continue;
        for (const l of group) {
          const next = amounts.get(l.id);
          if (next == null || Math.abs(next - Number(l.budgetAmount)) < 0.005) continue;
          remember(l);
          await tx.budgetCategoryAllocation.update({ where: { id: l.id }, data: { budgetAmount: next, source: "MANUAL" } });
          await tx.budgetAdjustment.create({ data: { budgetCategoryAllocationId: l.id, oldAmount: l.budgetAmount, newAmount: next, note: `Squared off: left over moved to ${target.name}` } });
          // Funding beyond the new amount goes with the leftover, largest first.
          let extra = roundMoney(l.funding.reduce((t, f) => t + Number(f.amount), 0) - next);
          for (const f of [...l.funding].sort((a, b) => Number(b.amount) - Number(a.amount))) {
            if (extra <= 0.005) break;
            const cut = Math.min(Number(f.amount), extra);
            extra = roundMoney(extra - cut);
            freed.set(f.sourceId, roundMoney((freed.get(f.sourceId) ?? 0) + cut));
            if (Number(f.amount) - cut <= 0.005) await tx.budgetFunding.delete({ where: { id: f.id } });
            else await tx.budgetFunding.update({ where: { id: f.id }, data: { amount: roundMoney(Number(f.amount) - cut) } });
          }
        }
        moves.push({ categoryId: c.categoryId, name: c.name, amount: moved });
      }
      const total = roundMoney(moves.reduce((t, m) => t + m.amount, 0));
      if (total <= 0.005) throw new ValidationError("Nothing is left to move in those categories.");

      const existing = lines.find((l) => l.categoryId === target!.id);
      let targetLine;
      if (existing) {
        remember(existing);
        const next = roundMoney(Number(existing.budgetAmount) + total);
        targetLine = await tx.budgetCategoryAllocation.update({ where: { id: existing.id }, data: { budgetAmount: next, source: "MANUAL" } });
        await tx.budgetAdjustment.create({ data: { budgetCategoryAllocationId: existing.id, oldAmount: existing.budgetAmount, newAmount: next, note: `Squared off: ${moves.map((m) => m.name).join(", ")}` } });
      } else {
        const max = await tx.budgetCategoryAllocation.aggregate({ where: { budgetPlanId: plan.id }, _max: { sortOrder: true } });
        targetLine = await tx.budgetCategoryAllocation.create({ data: { budgetPlanId: plan.id, categoryId: target.id, budgetAmount: total, source: "MANUAL", sortOrder: (max._max.sortOrder ?? -1) + 1 } });
        before.createdTarget = targetLine.id;
      }
      for (const [sourceId, amount] of freed) {
        await tx.budgetFunding.upsert({
          where: { allocationId_sourceId: { allocationId: targetLine.id, sourceId } },
          update: { amount: { increment: amount } },
          create: { allocationId: targetLine.id, sourceId, amount },
        });
      }
      const record: SquareOffRecord = { total, target: { categoryId: target.id, name: target.name }, moves, before };
      await tx.budgetPlan.update({ where: { id: plan.id }, data: { squaredOffAt: new Date(), squareOff: record as unknown as Prisma.InputJsonValue } });
      await audit(tx, userId, "budget", plan.id, "budget.square_off", `Squared off ${month}: ${total} moved to ${target.name}`, { moves, target: target.name } as unknown as Prisma.InputJsonValue);
      return { total, target: target.name, moves };
    },
    { timeout: 30_000 }
  );
}

/** Puts the month back as it was before squaring off. */
export async function undoSquareOff(userId: string, month: string) {
  return db.$transaction(async (tx: Tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"budget-funding:" + userId}))`;
    const plan = await tx.budgetPlan.findUnique({ where: { userId_month: { userId, month } } });
    if (!plan?.squaredOffAt || !plan.squareOff) throw new ValidationError("This month isn't squared off.");
    const record = plan.squareOff as unknown as SquareOffRecord;
    const { before } = record;
    const ids = before.lines.map((l) => l.id);
    const current = await tx.budgetCategoryAllocation.findMany({ where: { id: { in: ids }, budgetPlanId: plan.id } });
    for (const l of before.lines) {
      const now = current.find((c) => c.id === l.id);
      if (!now) continue;
      await tx.budgetCategoryAllocation.update({ where: { id: l.id }, data: { budgetAmount: l.amount } });
      await tx.budgetAdjustment.create({ data: { budgetCategoryAllocationId: l.id, oldAmount: now.budgetAmount, newAmount: l.amount, note: "Square-off undone" } });
    }
    const live = new Set(current.map((c) => c.id));
    await tx.budgetFunding.deleteMany({ where: { allocationId: { in: [...live] } } });
    const sources = new Set((await tx.budgetSource.findMany({ where: { budgetPlanId: plan.id }, select: { id: true } })).map((s) => s.id));
    for (const f of before.funding) {
      if (live.has(f.allocationId) && sources.has(f.sourceId)) await tx.budgetFunding.create({ data: { allocationId: f.allocationId, sourceId: f.sourceId, amount: f.amount } });
    }
    if (before.createdTarget) await tx.budgetCategoryAllocation.deleteMany({ where: { id: before.createdTarget, budgetPlanId: plan.id } });
    await tx.budgetPlan.update({ where: { id: plan.id }, data: { squaredOffAt: null, squareOff: Prisma.DbNull } });
    await audit(tx, userId, "budget", plan.id, "budget.square_off_undo", `Undid squaring off ${month}`, { total: record.total });
    return { total: record.total, target: record.target.name };
  });
}
