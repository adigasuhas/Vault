import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { squareOffOpen, trimGroup } from "@/lib/square-off";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("squareOffOpen", () => {
  it("opens in the last week of the month, and stays open once it's over", () => {
    expect(squareOffOpen("2027-01", d("2027-01-24"))).toBe(false);
    expect(squareOffOpen("2027-01", d("2027-01-25"))).toBe(true);
    expect(squareOffOpen("2027-02", d("2027-02-22"))).toBe(true);
    expect(squareOffOpen("2026-12", d("2027-01-03"))).toBe(true);
    expect(squareOffOpen("2027-02", d("2027-01-30"))).toBe(false);
  });
});

describe("trimGroup", () => {
  it("brings a plain line down by what's left", () => {
    const r = trimGroup([{ id: "a", categoryId: "eat", amount: 5000, used: 3760 }], "eat", 1240);
    expect(r).toEqual({ amounts: new Map([["a", 3760]]), moved: 1240 });
  });

  it("lowers a parent's envelope, and subcategories only where the envelope needs it", () => {
    // Food £200 with Dairy £60 (used 20) and Veg £80 (used 80); £100 left in Food.
    const r = trimGroup(
      [
        { id: "food", categoryId: "food", amount: 200, used: 0 },
        { id: "dairy", categoryId: "dairy", amount: 60, used: 20 },
        { id: "veg", categoryId: "veg", amount: 80, used: 80 },
      ],
      "food",
      100
    );
    expect(r.moved).toBe(100);
    expect(r.amounts.get("food")).toBe(100);
    expect(r.amounts.get("dairy")).toBe(20);
    expect(r.amounts.has("veg")).toBe(false);
  });

  it("takes from subcategories when there's no parent line", () => {
    const r = trimGroup(
      [
        { id: "dairy", categoryId: "dairy", amount: 60, used: 20 },
        { id: "veg", categoryId: "veg", amount: 80, used: 50 },
      ],
      "food",
      70
    );
    expect(r.moved).toBe(70);
    expect(r.amounts.get("dairy")).toBe(20);
    expect(r.amounts.get("veg")).toBe(50);
  });

  it("never moves more than is free", () => {
    const r = trimGroup([{ id: "v", categoryId: "veg", amount: 80, used: 70 }], "food", 50);
    expect(r.moved).toBe(10);
  });
});
