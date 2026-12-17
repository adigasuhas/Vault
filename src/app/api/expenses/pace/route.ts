import { authed } from "@/lib/api";
import { monthKey } from "@/lib/dates";
import { bookDuePlannedExpenses } from "@/lib/ledger";
import { userToday } from "@/lib/schedules";
import { spendingPace } from "@/lib/spending-pace";

export const dynamic = "force-dynamic";

/** `?month=YYYY-MM` (default: this month): spending per day and where the
 * month is heading, for all spending and each top-level category. `pace` is
 * null when there's nothing to go on. */
export const GET = authed(async (req, { userId }) => {
  const m = req.nextUrl.searchParams.get("month");
  const month = m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : monthKey(await userToday(userId));
  await bookDuePlannedExpenses(new Date(), userId);
  return { pace: await spendingPace(userId, month) };
});
