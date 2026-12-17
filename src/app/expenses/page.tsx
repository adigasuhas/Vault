"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { api, localMonth, localToday, newKey } from "@/lib/client";
import { formatMoney, SUPPORTED_CURRENCIES } from "@/lib/currencies";
import { formatDate } from "@/lib/format";
import { addDaysUTC, isoDate, monthLabel } from "@/lib/dates";
import { PageHeader, Panel, Section, EmptyState, SkeletonBlock, ErrorState } from "@/components/app/PageHeader";
import { MonthSwitcher } from "@/components/app/MonthSwitcher";
import { Money } from "@/components/app/Money";
import { StatusBadge } from "@/components/app/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmAction } from "@/components/ConfirmAction";
import { CalendarClock, MoreHorizontal, Plus, Receipt, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { SpendingPace } from "@/components/expenses/SpendingPace";
import { useCurrency } from "@/context/CurrencyContext";
import { CurrencySwitch, ExchangeRateConfirm, fmtRate, marketRate, useConversion } from "@/components/app/ExchangeRateConfirm";

interface Account { id: string; name: string; currency: string; currentBalance: string; status: string; accountType: string }
interface Category { id: string; name: string; defaultAccountId: string | null; parentId?: string | null; /** "Groceries › Dairy" for a subcategory. */ path?: string }
interface Expense {
  id: string;
  /** As reported, in `currency` (the user's primary currency by default). */
  amount: string;
  currency: string;
  /** Set when `currency` isn't the account's: what left the account, and the
   * confirmed rate (account currency per 1 `currency`). */
  accountAmount: string | null;
  exchangeRate: string | null;
  /** Logged ahead of its date: books itself on that day. */
  pending?: boolean;
  bookingError?: string | null;
  date: string;
  description: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  notes: string | null;
  oneTime: boolean;
  countInBudget: boolean;
  category: { id: string; name: string };
  /** Null for a one-time purchase logged without an account. */
  account: { id: string; name: string; currency: string; status: string } | null;
  project: { id: string; name: string } | null;
}
interface BudgetLine { categoryId: string; categoryName: string; budgetAmount: number; spent: number; accountId: string | null; id: string | null }
interface BudgetResp { month: string; currency: string; lines: BudgetLine[]; unbudgeted: BudgetLine[]; hasPlan: boolean }

const NEW_CAT = "__new__";

/** "1 GBP = 110.25 INR": a stored rate (account per 1 reported) the readable way round. */
function rateLabel(rate: number, reported: string, account: string) {
  return rate >= 1 ? `1 ${reported} = ${fmtRate(rate)} ${account}` : `1 ${account} = ${fmtRate(1 / rate)} ${reported}`;
}

/** A day's total, per currency: rupees and pounds are never added together. */
function dayTotal(items: Expense[]) {
  const by = new Map<string, number>();
  for (const e of items) if (!e.voidedAt) by.set(e.currency, (by.get(e.currency) ?? 0) + Number(e.amount));
  return [...by.entries()].map(([c, v]) => formatMoney(v, c)).join(" + ") || formatMoney(0, items[0].currency);
}

function relDay(iso: string) {
  const today = localToday();
  if (iso === today) return "Today";
  if (iso === isoDate(addDaysUTC(new Date(today), -1))) return "Yesterday";
  return formatDate(iso, { weekday: "short", day: "numeric", month: "short" });
}

/** Budget context for the category in the month the expense falls in. */
function useBudgetHint(month: string) {
  const cache = useRef(new Map<string, BudgetResp>());
  const [data, setData] = useState<BudgetResp | null>(null);
  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    const hit = cache.current.get(month);
    if (hit) return setData(hit);
    setData(null);
    api<BudgetResp>(`/api/budget?month=${month}`)
      .then((d) => {
        cache.current.set(month, d);
        setData(d);
      })
      .catch(() => {});
  }, [month]);
  const invalidate = () => cache.current.clear();
  return { data, invalidate };
}

function ExpenseForm({
  accounts,
  categories,
  initial,
  onSaved,
  onCancel,
  onCategoryCreated,
  defaultCategoryId,
}: {
  accounts: Account[];
  categories: Category[];
  initial?: Expense | null;
  onSaved: () => void;
  onCancel?: () => void;
  onCategoryCreated: (c: Category) => void;
  defaultCategoryId?: string;
}) {
  const editing = !!initial;
  const [amount, setAmount] = useState(initial ? String(Number(initial.amount)) : "");
  const [date, setDate] = useState(initial ? initial.date.slice(0, 10) : localToday());
  const [categoryId, setCategoryId] = useState(initial?.category.id ?? defaultCategoryId ?? "");
  const [accountId, setAccountId] = useState(initial?.account?.id ?? "");
  const fxCtx = useCurrency();
  const { primary, secondary } = fxCtx;
  // Expenses are reported in the primary currency unless the user switches.
  const [curChoice, setCur] = useState(initial?.currency ?? primary);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [newCat, setNewCat] = useState("");
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newKey());
  const touchedAccount = useRef(!!initial);
  const amountRef = useRef<HTMLInputElement>(null);
  const month = date.slice(0, 7);
  const { data: budget, invalidate } = useBudgetHint(month);

  // Pre-select the account the category's budget is paid from.
  useEffect(() => {
    if (touchedAccount.current || !categoryId) return;
    const line = budget?.lines.find((l) => l.categoryId === categoryId);
    const preferred = line?.accountId ?? categories.find((c) => c.id === categoryId)?.defaultAccountId;
    if (preferred && accounts.some((a) => a.id === preferred)) setAccountId(preferred);
  }, [categoryId, budget, categories, accounts]);
  useEffect(() => {
    if (!accountId && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  // A subcategory without a line of its own counts toward its parent's.
  const parentOf = (id: string) => categories.find((c) => c.id === id)?.parentId ?? null;
  const ownLine = budget ? [...budget.lines, ...budget.unbudgeted].find((l) => l.categoryId === categoryId && l.id) : null;
  const parentLine = !ownLine && budget && parentOf(categoryId) ? budget.lines.find((l) => l.categoryId === parentOf(categoryId) && l.id) : null;
  const line = ownLine ?? parentLine ?? null;
  // Categories budgeted for the expense's own month come first (including
  // subcategories of a budgeted parent); everything else is still allowed,
  // but clearly labelled as outside that budget.
  const budgetedIds = new Set((budget?.lines ?? []).filter((l) => l.id).map((l) => l.categoryId));
  for (const c of categories) if (c.parentId && budgetedIds.has(c.parentId)) budgetedIds.add(c.id);
  const budgetedCats = categories.filter((c) => budgetedIds.has(c.id));
  const otherCats = categories.filter((c) => !budgetedIds.has(c.id));
  const account = accounts.find((a) => a.id === accountId);
  const amt = Number(amount);
  // Primary and secondary, plus the account's own currency if it's neither.
  const curOptions = [...new Set([primary, secondary, account?.currency].filter((c): c is string => !!c))];
  // A currency that only the previous account offered falls back to primary.
  const cur = curOptions.includes(curChoice) ? curChoice : primary;
  const conv = useConversion(
    amt,
    cur,
    account?.currency ?? cur,
    initial?.exchangeRate && initial.account
      ? { from: initial.currency, to: initial.account.currency, rate: Number(initial.exchangeRate), debit: initial.accountAmount != null ? Number(initial.accountAmount) : null, amount: Number(initial.amount) }
      : undefined
  );
  // What leaves the account, in its currency.
  const debit = conv.needed ? conv.debit : amt;
  const ready = amt > 0 && !!categoryId && categoryId !== NEW_CAT && !!accountId && (!conv.needed || (conv.rate != null && conv.debit != null && conv.debit > 0));
  // The amount as the month's budget counts it (budgets can be in any currency).
  const budgetRate = budget ? marketRate(fxCtx, cur, budget.currency)?.rate ?? null : null;
  const amtInBudget = budgetRate != null ? amt * budgetRate : 0;
  const withDebit = (s: string) => (conv.needed && conv.debit != null && account ? `${s} · ${formatMoney(conv.debit, account.currency)} from ${account.name}` : s);
  const catName = categories.find((c) => c.id === categoryId)?.name;
  const today = localToday();
  const yesterday = isoDate(addDaysUTC(new Date(today), -1));
  // Logging ahead of time: allowed up to a year out, with the user's say-so.
  const maxDate = isoDate(addDaysUTC(new Date(today), 366));
  const future = date > today;
  const daysAhead = future ? Math.round((new Date(date).getTime() - new Date(today).getTime()) / 86_400_000) : 0;
  const whenShort = formatDate(date, { day: "numeric", month: "short" });
  const [askFuture, setAskFuture] = useState(false);
  const initialDebit = initial ? Number(initial.accountAmount ?? initial.amount) : 0;
  const overdraw = account && debit != null && !["CREDIT_CARD", "LOAN"].includes(account.accountType) && debit > Number(account.currentBalance) + (initial && initial.account?.id === account.id ? initialDebit : 0);

  async function createCategory() {
    if (!newCat.trim()) return;
    try {
      const r = await api<{ category: Category }>("/api/categories", { body: { name: newCat.trim() } });
      onCategoryCreated(r.category);
      setCategoryId(r.category.id);
      setNewCat("");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    // A future date is never logged without the user confirming it first.
    if (future) return setAskFuture(true);
    save(false);
  }

  async function save(planned: boolean) {
    // The confirmed rate travels with the expense whenever it's converted.
    const fx = conv.needed ? { exchangeRate: conv.rate!, accountAmount: conv.debit! } : {};
    setBusy(true);
    try {
      if (editing) {
        await api(`/api/expenses/${initial!.id}`, { method: "PATCH", body: { amount: amt, currency: cur, ...fx, date, categoryId, accountId, description: description || null, planned } });
        toast.success(planned ? `Saved for ${whenShort}. It books itself that day.` : initial!.pending ? "Saved. It's booked now." : "Expense corrected. The original stays on the statement with its reversal.");
      } else {
        const r = await api<{ duplicate: boolean; loanEmi?: { loanName: string; paidCount: number | null } }>("/api/expenses", { body: { amount: amt, date, categoryId, accountId, description: description || undefined, currency: cur, ...fx, idempotencyKey: key, planned } });
        toast.success(
          r.duplicate
            ? "Already logged. We didn't add it twice."
            : r.loanEmi
              ? `${formatMoney(amt, cur)} recorded as ${r.loanEmi.loanName} EMI${r.loanEmi.paidCount ? ` #${r.loanEmi.paidCount}` : ""}. It shows as paid in Loans & EMIs.`
              : planned
                ? `${formatMoney(amt, cur)} on ${catName} planned for ${whenShort}. It books itself that day; nothing has left ${account?.name ?? "the account"} yet.`
                : withDebit(`${formatMoney(amt, cur)} on ${catName} logged for ${whenShort}`) + "."
        );
        setAmount("");
        setDescription("");
        setKey(newKey());
        amountRef.current?.focus();
      }
      invalidate();
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className={cn("grid gap-3", curOptions.length > 1 ? "sm:grid-cols-[1.5fr_1.2fr_1.2fr]" : "sm:grid-cols-[1.1fr_1.3fr_1.3fr]")}>
        <div className="space-y-1.5">
          <Label htmlFor="x-amt">Amount{curOptions.length > 1 ? "" : ` (${cur})`}</Label>
          <div className="flex gap-1.5">
            <div className="relative min-w-0 flex-1">
              <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">{SUPPORTED_CURRENCIES.find((c) => c.code === cur)?.symbol ?? ""}</span>
              <Input ref={amountRef} id="x-amt" autoFocus type="number" inputMode="decimal" step="0.01" min="0" required value={amount} onChange={(e) => setAmount(e.target.value)} className="h-10 pl-8 text-lg font-medium tabular-nums" placeholder="0" />
            </div>
            {curOptions.length > 1 && <CurrencySwitch options={curOptions} value={cur} onChange={setCur} />}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Category</Label>
          <Select value={categoryId} onValueChange={setCategoryId}>
            <SelectTrigger className="h-10 w-full"><SelectValue placeholder="Choose category" /></SelectTrigger>
            <SelectContent>
              {budgetedCats.length > 0 && (
                <SelectGroup>
                  <SelectLabel>In the {monthLabel(month, "short")} budget</SelectLabel>
                  {budgetedCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.path ?? c.name}</SelectItem>)}
                </SelectGroup>
              )}
              {budgetedCats.length > 0 && otherCats.length > 0 && <SelectSeparator />}
              {otherCats.length > 0 && (
                <SelectGroup>
                  <SelectLabel>{budgetedCats.length ? `Not budgeted in ${monthLabel(month, "short")}` : budget ? `No budget for ${monthLabel(month, "short")}` : "Categories"}</SelectLabel>
                  {otherCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.path ?? c.name}</SelectItem>)}
                </SelectGroup>
              )}
              <SelectSeparator />
              <SelectItem value={NEW_CAT}>+ New category…</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Paid from</Label>
          <Select value={accountId} onValueChange={(v) => { touchedAccount.current = true; setAccountId(v); }}>
            <SelectTrigger className="h-10 w-full"><SelectValue placeholder="Choose account" /></SelectTrigger>
            <SelectContent>
              {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name} <span className="text-muted-foreground">· {formatMoney(a.currentBalance, a.currency)}</span></SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {account && <ExchangeRateConfirm conv={conv} amount={amt} accountName={account.name} />}

      {categoryId === NEW_CAT && (
        <div className="flex gap-2">
          <Input autoFocus value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="Category name, like Pets" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), createCategory())} />
          <Button type="button" variant="outline" onClick={createCategory}>Create</Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="x-date">Date</Label>
          <div className="flex items-center gap-1.5">
            {[["Today", today], ["Yesterday", yesterday]].map(([l, v]) => (
              <button key={l} type="button" onClick={() => setDate(v)} className={cn("h-9 cursor-pointer rounded-lg border px-3 text-xs transition-colors", date === v ? "border-foreground/40 bg-card font-medium" : "border-border text-muted-foreground hover:text-foreground")}>
                {l}
              </button>
            ))}
            <Input id="x-date" type="date" required max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} aria-describedby={future ? "x-future" : undefined} className="w-[150px]" />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="x-desc">Note</Label>
          <Input id="x-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What was it? (optional)" />
        </div>
      </div>

      {future && (
        <div id="x-future" role="status" className="settle flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-soft px-3.5 py-2.5 text-xs">
          <CalendarClock className="mt-px h-4 w-4 shrink-0 text-warning" />
          <p className="max-w-prose text-pretty">
            <span className="font-medium text-foreground">This is for a future date: {formatDate(date, { weekday: "long", day: "numeric", month: "long" })}</span>
            {daysAhead === 1 ? ", tomorrow" : `, ${daysAhead} days from now`}. It&apos;s saved as planned: {account ? `${account.name}'s balance` : "your balance"} and what&apos;s spent don&apos;t change until that day, when it books itself. You&apos;ll be asked to confirm.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="min-h-5 text-xs text-muted-foreground">
          {categoryId && categoryId !== NEW_CAT && (
            budget === null ? <span>Checking {monthLabel(month, "short")} budget…</span>
            : line ? (
              <span>
                {parentLine ? `${catName} counts toward ${parentLine.categoryName}` : catName} in {monthLabel(month)}:{" "}
                <span className={cn("tabular-nums", line.budgetAmount - line.spent - (amtInBudget || 0) < 0 ? "text-negative" : "text-foreground")}>
                  {formatMoney(Math.max(line.budgetAmount - line.spent, 0), budget.currency)} left of {formatMoney(line.budgetAmount, budget.currency)}
                </span>
                {amt > 0 && line.budgetAmount - line.spent - amtInBudget < 0 && ". This takes it over budget."}
              </span>
            ) : (
              <span>No budget for {catName} in {monthLabel(month)}.</span>
            )
          )}
          {overdraw && <span className="ml-2 text-warning">More than {account!.name}&apos;s balance.</span>}
          {line && budget && cur !== budget.currency && <span className="ml-2">Converted to {budget.currency} for the budget.</span>}
        </div>
        <div className="flex gap-2">
          {onCancel && <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>}
          <Button type="submit" disabled={busy || !ready}>
            {busy ? "Saving…" : future ? `${editing ? "Save" : "Log"} for ${whenShort}…` : editing ? (conv.needed ? "Confirm rate & save" : initial?.pending ? "Save and book now" : "Save correction") : conv.needed ? "Confirm rate & log" : "Log expense"}
          </Button>
        </div>
      </div>

      <ConfirmAction
        open={askFuture}
        onOpenChange={setAskFuture}
        destructive={false}
        title={`Log this for ${formatDate(date, { weekday: "long", day: "numeric", month: "long", ...(date.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) })}?`}
        description={
          <>
            <p>
              <b className="text-foreground">{formatMoney(amt, cur)}</b> on {catName ?? "this category"}
              {account ? <> from <b className="text-foreground">{account.name}</b>{conv.needed && conv.debit != null ? ` (${formatMoney(conv.debit, account.currency)})` : ""}</> : null}, {daysAhead === 1 ? "tomorrow" : `${daysAhead} days from now`}.
            </p>
            <p>Until then it&apos;s planned: no money leaves the account and it doesn&apos;t count as spent. On that day it books itself. You can edit or cancel it under Upcoming before then.</p>
          </>
        }
        confirmLabel={`Yes, log for ${whenShort}`}
        onConfirm={() => save(true)}
      />
    </form>
  );
}

export default function ExpensesPage() {
  const search = useSearchParams();
  const [month, setMonth] = useState(localMonth());
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [expenses, setExpenses] = useState<Expense[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterCat, setFilterCat] = useState("ALL");
  const [filterAcct, setFilterAcct] = useState("ALL");
  const [sort, setSort] = useState<"newest" | "oldest" | "largest" | "smallest">("newest");
  const [textFilter, setTextFilter] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [composer, setComposer] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [removing, setRemoving] = useState<Expense | null>(null);
  /** Planned expenses (logged ahead of their date), soonest first. */
  const [upcoming, setUpcoming] = useState<Expense[]>([]);
  /** Bumped when an expense changes, so the spending pace follows. */
  const [stamp, setStamp] = useState(0);
  const [showPace, setShowPace] = useState(false);

  useEffect(() => {
    if (search.get("new") === "1") setComposer(true);
  }, [search]);

  const loadRefs = useCallback(async () => {
    const [a, c] = await Promise.all([api<{ accounts: Account[] }>("/api/accounts"), api<{ categories: Category[] }>("/api/categories")]);
    setAccounts(a.accounts.filter((x) => x.status !== "CLOSED"));
    setCategories(c.categories);
  }, []);
  const loadList = useCallback(async () => {
    setError(null);
    try {
      const [d, u] = await Promise.all([
        api<{ expenses: Expense[] }>(`/api/expenses?month=${month}&kind=monthly&includeVoided=1`),
        api<{ expenses: Expense[] }>("/api/expenses?upcoming=1"),
      ]);
      setExpenses(d.expenses);
      setUpcoming(u.expenses);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [month]);
  useEffect(() => {
    loadRefs().catch((e) => setError(e.message));
  }, [loadRefs]);
  useEffect(() => {
    setExpenses(null);
    loadList();
  }, [loadList]);

  const live = useMemo(() => (expenses ?? []).filter((e) => !e.voidedAt), [expenses]);
  const parentOfCat = useMemo(() => new Map(categories.map((c) => [c.id, c.parentId ?? null])), [categories]);
  const visible = useMemo(() => {
    const q = textFilter.trim().toLowerCase();
    const list = (expenses ?? []).filter(
      (e) =>
        (showRemoved || !e.voidedAt) &&
        // A parent category takes in its subcategories.
        (filterCat === "ALL" || e.category.id === filterCat || parentOfCat.get(e.category.id) === filterCat) &&
        (filterAcct === "ALL" || e.account?.id === filterAcct) &&
        (!q || `${e.description ?? ""} ${e.category.name} ${e.account?.name ?? ""}`.toLowerCase().includes(q))
    );
    const amt = (e: Expense) => Number(e.amount);
    if (sort === "oldest") list.sort((a, b) => a.date.localeCompare(b.date));
    if (sort === "largest") list.sort((a, b) => amt(b) - amt(a));
    if (sort === "smallest") list.sort((a, b) => amt(a) - amt(b));
    return list;
  }, [expenses, showRemoved, filterCat, filterAcct, textFilter, sort, parentOfCat]);
  const byDay = useMemo(() => {
    // Grouped by day when sorted by date; a flat list when sorted by amount.
    if (sort === "largest" || sort === "smallest") return [["", visible] as [string, Expense[]]];
    const m = new Map<string, Expense[]>();
    for (const e of visible) {
      const d = e.date.slice(0, 10);
      m.set(d, [...(m.get(d) ?? []), e]);
    }
    return [...m.entries()];
  }, [visible, sort]);
  // Categories with spending this month, plus their parents (to see a whole group).
  const usedCats = useMemo(() => {
    const ids = new Set((expenses ?? []).map((e) => e.category.id));
    for (const id of [...ids]) {
      const p = parentOfCat.get(id);
      if (p) ids.add(p);
    }
    return categories.filter((c) => ids.has(c.id));
  }, [expenses, categories, parentOfCat]);
  // What the filters leave: count, total per currency, share of the month,
  // and (for one account) what actually left it.
  const filtering = filterCat !== "ALL" || filterAcct !== "ALL" || textFilter.trim() !== "";
  const filtered = useMemo(() => {
    const shown = visible.filter((e) => !e.voidedAt);
    const byCur = new Map<string, number>();
    for (const e of shown) byCur.set(e.currency, (byCur.get(e.currency) ?? 0) + Number(e.amount));
    const acct = filterAcct !== "ALL" ? accounts.find((a) => a.id === filterAcct) : undefined;
    const fromAccount = acct ? shown.reduce((t, e) => t + Number(e.accountAmount ?? e.amount), 0) : null;
    const converted = acct ? shown.some((e) => e.accountAmount != null) : false;
    return { count: shown.length, byCur: [...byCur.entries()].sort((a, b) => b[1] - a[1]), acct, fromAccount, converted };
  }, [visible, filterAcct, accounts]);
  // Totals stay per currency — a USD forex-card spend is never added to rupees.
  const totals = useMemo(() => {
    const byCur = new Map<string, number>();
    const byCat = new Map<string, { name: string; cur: string; v: number }>();
    for (const e of live) {
      byCur.set(e.currency, (byCur.get(e.currency) ?? 0) + Number(e.amount));
      const k = `${e.category.name}|${e.currency}`;
      const c = byCat.get(k) ?? { name: e.category.name, cur: e.currency, v: 0 };
      c.v += Number(e.amount);
      byCat.set(k, c);
    }
    return { byCur: [...byCur.entries()].sort((a, b) => b[1] - a[1]), top: [...byCat.values()].sort((a, b) => b.v - a.v).slice(0, 5) };
  }, [live]);

  async function remove(e: Expense, reason?: string) {
    try {
      await api(`/api/expenses/${e.id}`, { method: "DELETE", body: { reason } });
      toast.success(
        e.pending
          ? `Cancelled. Nothing had left ${e.account?.name ?? "the account"}, and it won't be booked.`
          : e.account
            ? `Removed. ${formatMoney(e.accountAmount ?? e.amount, e.account.currency)} is back in ${e.account.name}.`
            : "Removed."
      );
      refreshAll();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  const refreshAll = () => {
    setStamp((n) => n + 1);
    loadList();
    loadRefs();
  };

  return (
    <div className="space-y-8">
      <PageHeader
        title="Expenses"
        description="Log what you spend, on any date. Each expense counts toward the budget for its own month."
        actions={
          <>
            <MonthSwitcher month={month} onChange={setMonth} />
            <Button variant="outline" aria-expanded={showPace} aria-controls="pace" title="Spending per day, and where the month is heading" onClick={() => setShowPace((v) => !v)}>{showPace ? "Hide pace" : "Show pace"}</Button>
            <Button onClick={() => setComposer((c) => !c)} variant={composer ? "outline" : "default"}>{composer ? "Close" : <><Plus /> Log expense</>}</Button>
          </>
        }
      />
      {error && <ErrorState message={error} onRetry={refreshAll} />}

      {composer && (
        <Panel className="settle">
          {accounts.length === 0 ? (
            <EmptyState title="Add an account first">Expenses are paid from an account, card or wallet.</EmptyState>
          ) : (
            <ExpenseForm accounts={accounts} categories={categories} defaultCategoryId={search.get("category") ?? undefined} onSaved={refreshAll} onCategoryCreated={(c) => setCategories((cs) => [...cs, c])} />
          )}
        </Panel>
      )}

      {showPace && <div id="pace"><SpendingPace month={month} stamp={stamp} /></div>}

      {upcoming.length > 0 && (
        <Section title="Upcoming" description="Logged ahead of their date. Each books itself on its day; until then nothing leaves the account and it isn't counted as spent.">
          <Panel padded={false}>
            <ul className="divide-y divide-border/70">
              {upcoming.map((e) => (
                <li key={e.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="w-14 shrink-0 text-center">
                    <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{formatDate(e.date, { month: "short" })}</p>
                    <p className="text-lg leading-tight font-semibold tabular-nums">{formatDate(e.date, { day: "numeric" })}</p>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{e.description || e.category.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {e.description ? `${e.category.name} · ` : ""}{e.account?.name ?? "No account"} · {formatDate(e.date, { weekday: "long" })}
                    </p>
                    {e.bookingError && <p className="mt-0.5 text-xs text-negative">Couldn&apos;t book: {e.bookingError}</p>}
                  </div>
                  {e.bookingError ? <StatusBadge tone="negative">Not booked</StatusBadge> : <StatusBadge tone="outline">Planned</StatusBadge>}
                  <div className="text-right">
                    <Money value={-Number(e.amount)} currency={e.currency} signed tone="muted" className="text-sm font-medium" />
                    {e.accountAmount && e.account && <p className="text-[11px] text-muted-foreground tabular-nums">{formatMoney(e.accountAmount, e.account.currency)}</p>}
                  </div>
                  <div className="w-8">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for planned ${e.description || e.category.name}`}><MoreHorizontal className="h-4 w-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setEditing(e)}>Edit…</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => setRemoving(e)}>Cancel it…</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      <Section
        title="Logged"
        description={`Everything dated in ${monthLabel(month)}`}
      >
        <div className="grid gap-6 lg:grid-cols-[1fr_260px]">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={textFilter} onChange={(e) => setTextFilter(e.target.value)} placeholder="Search" aria-label="Search expenses" className="w-40 pl-8" />
              </div>
              <Select value={filterCat} onValueChange={setFilterCat}>
                <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All categories</SelectItem>
                  {usedCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.path ?? c.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filterAcct} onValueChange={setFilterAcct}>
                <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All accounts</SelectItem>
                  {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
                <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="newest">Newest first</SelectItem>
                  <SelectItem value="oldest">Oldest first</SelectItem>
                  <SelectItem value="largest">Largest first</SelectItem>
                  <SelectItem value="smallest">Smallest first</SelectItem>
                </SelectContent>
              </Select>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input type="checkbox" className="accent-[var(--brass)]" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
                Show removed
              </label>
            </div>
            {filtering && expenses !== null && (
              <div aria-live="polite" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-border bg-card px-4 py-3 shadow-card">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">
                    {[
                      filterCat !== "ALL" ? (categories.find((c) => c.id === filterCat)?.path ?? "Category") : null,
                      filterAcct !== "ALL" ? (filtered.acct?.name ?? "Account") : null,
                      textFilter.trim() ? `“${textFilter.trim()}”` : null,
                    ].filter(Boolean).join(" · ")}
                    {" · "}
                    {filtered.count} {filtered.count === 1 ? "expense" : "expenses"} in {monthLabel(month)}
                  </p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums">
                    {filtered.byCur.length ? filtered.byCur.map(([cur, v]) => formatMoney(v, cur)).join(" + ") : "–"}
                    {filtered.byCur.length === 1 && (() => {
                      const [cur, v] = filtered.byCur[0];
                      const monthTotal = totals.byCur.find(([c]) => c === cur)?.[1] ?? 0;
                      return monthTotal > 0 && v < monthTotal ? <span className="ml-2 text-xs font-normal text-muted-foreground">{Math.round((v / monthTotal) * 100)}% of the month&apos;s {cur} spending</span> : null;
                    })()}
                  </p>
                  {filtered.acct && filtered.converted && filtered.fromAccount != null && (
                    <p className="text-xs text-muted-foreground tabular-nums">{formatMoney(filtered.fromAccount, filtered.acct.currency)} taken from {filtered.acct.name}</p>
                  )}
                </div>
                <Button size="sm" variant="ghost" onClick={() => { setFilterCat("ALL"); setFilterAcct("ALL"); setTextFilter(""); }}>
                  <X className="h-3.5 w-3.5" /> Clear filters
                </Button>
              </div>
            )}
            <Panel padded={false}>
              {expenses === null ? (
                <div className="space-y-2 p-5">{[0, 1, 2, 3].map((i) => <SkeletonBlock key={i} className="h-10" />)}</div>
              ) : byDay.length === 0 && filtering && (expenses ?? []).length > 0 ? (
                <p className="px-5 py-8 text-center text-sm text-muted-foreground">No expenses in {monthLabel(month)} match these filters.</p>
              ) : byDay.length === 0 ? (
                <div className="p-5">
                  <EmptyState icon={<Receipt className="h-5 w-5" />} title={`Nothing logged in ${monthLabel(month)}`} action={!composer ? <Button size="sm" variant="outline" onClick={() => setComposer(true)}>Log an expense</Button> : undefined}>
                    You can still log something for this month. Just pick its date in the form.
                  </EmptyState>
                </div>
              ) : (
                byDay.map(([day, items]) => (
                  <div key={day}>
                    {day && <div className="flex items-center justify-between border-b border-border bg-muted/40 px-5 py-1.5 text-[11px] font-medium text-muted-foreground">
                      <span>{relDay(day)}</span>
                      <span className="tabular-nums">{dayTotal(items)}</span>
                    </div>}
                    <ul className="divide-y divide-border/70">
                      {items.map((e) => (
                        <li key={e.id} className={cn("flex items-center gap-3 px-5 py-3", e.voidedAt && "opacity-60")}>
                          <div className="min-w-0 flex-1">
                            <p className={cn("truncate text-sm", e.voidedAt && "line-through")}>{e.description || e.category.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {!day && `${formatDate(e.date, { day: "numeric", month: "short" })} · `}
                              {e.description ? `${e.category.name} · ` : ""}{e.account?.name ?? "No account"}
                              {e.voidReason && ` · removed: ${e.voidReason}`}
                            </p>
                          </div>
                          {e.voidedAt && <StatusBadge tone="neutral">Removed</StatusBadge>}
                          <div className="text-right">
                            <Money value={-Number(e.amount)} currency={e.currency} signed tone={e.voidedAt ? "muted" : "plain"} className="text-sm font-medium" />
                            {e.accountAmount && e.account && (
                              <p className="text-[11px] text-muted-foreground tabular-nums" title={e.exchangeRate ? rateLabel(Number(e.exchangeRate), e.currency, e.account.currency) : undefined}>
                                <span className="sr-only">Taken from {e.account.name}: </span>
                                {formatMoney(e.accountAmount, e.account.currency)}
                                {e.exchangeRate && <span className="hidden sm:inline"> · {rateLabel(Number(e.exchangeRate), e.currency, e.account.currency)}</span>}
                              </p>
                            )}
                          </div>
                          <div className="w-8">
                            {!e.voidedAt && e.account?.status !== "CLOSED" && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon-sm" aria-label="Expense actions"><MoreHorizontal className="h-4 w-4" /></Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuItem onClick={() => setEditing(e)}>Edit…</DropdownMenuItem>
                                  <DropdownMenuItem variant="destructive" onClick={() => setRemoving(e)}>Remove…</DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </Panel>
          </div>

          <aside className="space-y-4">
            <Panel>
              <p className="eyebrow">Spent in {monthLabel(month, "short")}</p>
              {totals.byCur.length === 0 ? (
                <p className="mt-1.5 text-xl font-semibold tabular-nums">–</p>
              ) : (
                totals.byCur.map(([cur, v]) => <p key={cur} className="mt-1.5 text-xl font-semibold tabular-nums">{formatMoney(v, cur)}</p>)
              )}
              <p className="mt-1 text-xs text-muted-foreground">{live.length} {live.length === 1 ? "expense" : "expenses"}. Money spent outside your monthly routine goes in the <Link href="/notebook" className="underline underline-offset-2 hover:text-foreground">Notebook</Link>.</p>
              {totals.top.length > 0 && (
                <ul className="mt-4 space-y-2 border-t border-border pt-4 text-xs">
                  {totals.top.map((t) => (
                    <li key={`${t.name}|${t.cur}`} className="flex justify-between gap-2"><span className="truncate text-muted-foreground">{t.name}</span><span className="tabular-nums">{formatMoney(t.v, t.cur)}</span></li>
                  ))}
                </ul>
              )}
            </Panel>
          </aside>
        </div>
      </Section>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing?.pending ? "Edit planned expense" : "Edit expense"}</DialogTitle>
            <DialogDescription>
              {editing?.pending
                ? "Nothing has been booked yet. Keep a future date and it stays planned; pick today or earlier and it's booked now."
                : "Saving books a correction: the original is reversed on the statement and the corrected expense is recorded."}
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <ExpenseForm
              accounts={accounts}
              categories={categories}
              initial={editing}
              onSaved={() => { setEditing(null); refreshAll(); }}
              onCancel={() => setEditing(null)}
              onCategoryCreated={(c) => setCategories((cs) => [...cs, c])}
            />
          )}
          <DialogFooter className="hidden" />
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing?.pending ? "Cancel this planned expense?" : "Remove this expense?"}
        withReason="Reason"
        description={
          removing && removing.pending ? (
            <p>
              {removing.description || removing.category.name} · {formatMoney(removing.amount, removing.currency)} planned for {formatDate(removing.date)}. Nothing has left{" "}
              <b className="text-foreground">{removing.account?.name ?? "the account"}</b>, so nothing goes back; it just won&apos;t be booked.
            </p>
          ) : removing && (
            <>
              <p>
                {removing.description || removing.category.name} · {formatMoney(removing.amount, removing.currency)} on {formatDate(removing.date)}.{" "}
                {removing.accountAmount && removing.account ? <>{formatMoney(removing.accountAmount, removing.account.currency)} goes back to </> : "The amount goes back to "}
                <b className="text-foreground">{removing.account?.name}</b> and stops counting toward the {removing.category.name} budget.
              </p>
              <p>The entry stays on the statement, struck through, with a reversal next to it.</p>
            </>
          )
        }
        confirmLabel={removing?.pending ? "Cancel it" : "Remove expense"}
        onConfirm={(reason) => remove(removing!, reason)}
      />
    </div>
  );
}
