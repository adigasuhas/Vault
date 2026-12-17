import { describe, it, expect } from "vitest";
import { combine, dailyAllowance, dayOver, paceOf, splitOneOffs, type PaceExpense } from "@/lib/pace";

const e = (day: number, amount: number, label = "x", planned = false): PaceExpense => ({ day, amount, label, planned });
const month = (expenses: PaceExpense[], today: number | null, last: PaceExpense[] = []) => paceOf({ expenses, last, daysInMonth: 30, lastDays: 30, today });
const steady = [e(2, 300), e(5, 300), e(9, 300)];

describe("paceOf", () => {
  it("carries an everyday pace to the end of the month", () => {
    const p = month(steady, 10);
    expect(p).toMatchObject({ spent: 900, perDay: 90, basis: "own", projected: 2700 });
    expect(p.actual).toHaveLength(11);
    expect(p.projection).toHaveLength(21);
    expect(p.projection![0]).toBe(p.actual[10]);
  });

  it("counts rent once instead of repeating it every day", () => {
    const p = month([e(1, 15000, "Rent"), ...steady], 10);
    expect(p.projected).toBe(15000 + 2700);
    expect(p.once).toEqual([{ label: "Rent", amount: 15000 }]);
  });

  it("doesn't invent a pace from one or two days of spending", () => {
    expect(month([e(1, 15000)], 1)).toMatchObject({ basis: "none", projected: 15000 });
    expect(month([e(3, 100), e(4, 90)], 12)).toMatchObject({ basis: "none", projected: 190 });
  });

  it("leans on last month's everyday rate early on, and only then", () => {
    const last = [e(3, 600), e(12, 600), e(20, 600)];
    expect(month([e(1, 50)], 2, last)).toMatchObject({ basis: "last", perDay: 60, projected: 50 + 60 * 28 });
    expect(month([], 1, last)).toMatchObject({ basis: "last", projected: 60 * 29 });
    expect(month([e(1, 50)], 11, last).basis).toBe("none");
  });

  it("adds planned expenses on their own dates, on top of the pace", () => {
    const p = month([...steady, e(20, 500, "Trip", true)], 10);
    expect(p).toMatchObject({ spent: 900, planned: 500, perDay: 90, projected: 3200 });
    expect(p.projection![10] - p.projection![9]).toBe(590);
  });

  it("projects nothing for a month that's over, or past the last day", () => {
    expect(month(steady, null)).toMatchObject({ projected: null, projection: null, perDay: 30 });
    expect(month(steady, 30).projected).toBe(900);
  });

  it("lines last month up day by day when the months differ in length", () => {
    const p = paceOf({ expenses: [], last: [e(28, 100)], daysInMonth: 31, lastDays: 28, today: 5 });
    expect(p.last).toHaveLength(32);
    expect(p.last[31]).toBe(100);
    const short = paceOf({ expenses: [], last: [e(31, 100)], daysInMonth: 28, lastDays: 31, today: 5 });
    expect(short.last).toHaveLength(29);
    expect(short.lastTotal).toBe(100);
  });
});

describe("splitOneOffs", () => {
  it("peels off bills one after another", () => {
    const { everyday, once } = splitOneOffs([e(1, 15000), e(3, 1600), e(5, 100), e(6, 90), e(7, 80)]);
    expect(once.map((x) => x.amount)).toEqual([15000, 1600]);
    expect(everyday).toHaveLength(3);
  });
});

describe("combine", () => {
  it("is exactly the sum of its categories", () => {
    const food = month(steady, 10);
    const rent = month([e(1, 15000, "Rent")], 10);
    const all = combine([food, rent])!;
    expect(all.projected).toBe(food.projected! + rent.projected!);
    expect(all).toMatchObject({ spent: 15900, perDay: 90, basis: "own" });
    expect(all.projection!.at(-1)).toBe(all.projected);
    expect(combine([])).toBeNull();
  });
});

describe("against a budget", () => {
  it("says which day it runs out, and what's left per day", () => {
    const p = month(steady, 10);
    expect(dayOver(p, 1800)).toBe(21);
    expect(dayOver(p, 2700)).toBeNull();
    expect(dayOver(p, 500)).toBe(5);
    expect(dailyAllowance(p, 1900)).toBe(50);
    expect(dailyAllowance(p, 500)!).toBeLessThan(0);
    expect(dailyAllowance(month(steady, 30), 5000)).toBeNull();
  });
});
