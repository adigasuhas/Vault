import { z } from "zod";
import { db } from "@/lib/db";
import { authed } from "@/lib/api";
import { verifyPassword } from "@/lib/crypto";
import { editBalance } from "@/lib/ledger";
import { rateLimit } from "@/lib/rate-limit";
import { parseJson, ValidationError, zSignedMoney } from "@/lib/validate";

export const dynamic = "force-dynamic";

const schema = z.object({
  balance: zSignedMoney,
  comment: z.string().trim().min(3, "Say why, in a few words.").max(300),
  password: z.string().min(1, "Enter your password.").max(200),
});

/** Sets an account's balance by hand, after the user's password. The ledger
 * gets a flagged adjustment for the difference; nothing is overwritten. */
export const POST = authed<{ id: string }>(async (req, { userId, params }) => {
  const input = await parseJson(req, schema);
  const limit = await rateLimit(`balance-edit:${userId}`, 6, 15 * 60 * 1000);
  if (!limit.ok) throw new ValidationError("Too many tries. Wait a few minutes and try again.");
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
  if (!user.passwordHash) throw new ValidationError("Set a password for your account first.");
  // Not a 401: a wrong password here isn't a lost session.
  if (!verifyPassword(input.password, user.passwordHash)) throw new ValidationError("That password isn't right.");
  return editBalance(userId, params.id, input.balance, input.comment);
});
