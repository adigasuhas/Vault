import { z } from "zod";
import { authed } from "@/lib/api";
import { parseJson } from "@/lib/validate";
import { squareOff, undoSquareOff } from "@/lib/square-off";

export const dynamic = "force-dynamic";

const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "must be YYYY-MM");

/** Moves what's left in the chosen categories into a kept-aside line
 * (Savings by default). Planning only: no money moves between accounts. */
export const POST = authed(async (req, { userId }) => {
  const input = await parseJson(req, z.object({ month: MONTH, categoryIds: z.array(z.string().min(1)).min(1).max(200), targetId: z.string().min(1).optional() }));
  return squareOff(userId, input.month, input.categoryIds, input.targetId);
});

/** Undoes squaring off a month. */
export const DELETE = authed(async (req, { userId }) => {
  const input = await parseJson(req, z.object({ month: MONTH }));
  return undoSquareOff(userId, input.month);
});
