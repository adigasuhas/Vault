import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { authed } from "@/lib/api";
import { parseJson, ValidationError } from "@/lib/validate";
import { addAllocationSchema } from "@/lib/schemas";
import { audit, type Tx } from "@/lib/ledger";
import { ensureMonthPlan, newPlanCurrency, setRepeat } from "@/lib/budget";
import { createCategoryTx } from "@/lib/categories";
import { applyLineFunding, assertLineLinks, prepareFunding } from "@/lib/budget-funding";

export const dynamic = "force-dynamic";

/** One workflow for adding a budget line: category (existing, or a new one,
 * optionally as a subcategory), the account/card it's paid from, amount,
 * which months it repeats in (every month, or only some), where its money
 * comes from, and (optionally) the loan or scheduled payment it plans for.
 * The line and its funding are saved together, or not at all. Nothing here
 * moves money: budgets are plans. */
export const POST = authed(async (req, { userId }) => {
  const input = await parseJson(req, addAllocationSchema);
  if (input.accountId) {
    const acct = await db.account.findFirst({ where: { id: input.accountId, userId, status: { not: "CLOSED" } } });
    if (!acct) throw new ValidationError("Choose an open account or card.");
  }
  await assertLineLinks(userId, input);
  await ensureMonthPlan(userId, input.month);
  const currency = await newPlanCurrency(userId);
  const plan = await db.budgetPlan.upsert({
    where: { userId_month: { userId, month: input.month } },
    update: {},
    create: { userId, month: input.month, currency },
  });
  const prep = input.funding?.length ? await prepareFunding(userId, plan.id, input.funding) : null;

  try {
    return await db.$transaction(
      async (tx: Tx) => {
        let category = input.categoryId ? await tx.category.findFirst({ where: { id: input.categoryId, userId } }) : null;
        if (input.categoryId && !category) throw new ValidationError("Category not found.");
        if (!category && input.newCategoryName) {
          category = await createCategoryTx(tx, userId, { name: input.newCategoryName, parentId: input.newCategoryParentId ?? null });
        }
        if (!category) throw new ValidationError("Choose a category.");

        const existing = await tx.budgetCategoryAllocation.findUnique({
          where: { budgetPlanId_categoryId: { budgetPlanId: plan.id, categoryId: category.id } },
        });
        if (existing) throw new ValidationError(`${category.name} is already in this month's budget. Edit it instead.`);
        const max = await tx.budgetCategoryAllocation.aggregate({ where: { budgetPlanId: plan.id }, _max: { sortOrder: true } });
        const allocation = await tx.budgetCategoryAllocation.create({
          data: {
            budgetPlanId: plan.id,
            categoryId: category.id,
            budgetAmount: input.budgetAmount,
            accountId: input.accountId ?? null,
            source: "MANUAL",
            sortOrder: (max._max.sortOrder ?? -1) + 1,
            loanId: input.loanId ?? null,
            paymentScheduleId: input.paymentScheduleId ?? null,
          },
        });
        // Every month, or only the months picked. Without either, just this month.
        const repeat = input.repeat ?? (input.recurring ? ({ mode: "MONTHLY" } as const) : null);
        if (repeat) {
          await setRepeat(tx, userId, category.id, input.month, repeat, { amount: input.budgetAmount, accountId: input.accountId ?? null, currency: plan.currency });
        } else if (!category.defaultAccountId && input.accountId) {
          await tx.category.update({ where: { id: category.id }, data: { defaultAccountId: input.accountId } });
        }
        if (prep && input.funding) await applyLineFunding(tx, userId, prep, allocation.id, input.funding);
        await audit(tx, userId, "budget", allocation.id, "budget.add", `Budgeted ${category.name} for ${input.month}`, {
          amount: input.budgetAmount,
          repeat: input.repeat ?? (input.recurring ? { mode: "MONTHLY" } : null),
          loanId: input.loanId ?? null,
          paymentScheduleId: input.paymentScheduleId ?? null,
        });
        return Response.json({ allocation, category }, { status: 201 });
      },
      { timeout: 30_000 }
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new ValidationError("That category already exists.");
    }
    throw err;
  }
});
