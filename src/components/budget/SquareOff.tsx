"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/client";
import { formatMoney } from "@/lib/currencies";
import { formatDate } from "@/lib/format";
import { monthLabel } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmAction } from "@/components/ConfirmAction";
import type { Budget } from "@/components/budget/types";

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Squaring off a month: in its last week (or once it's over), what's left in
 * the categories the user picks moves into Savings in the same budget. A
 * one-line notice, then a short list to pick from. Planning only.
 */
export function SquareOff({ data, onChanged }: { data: Budget; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const { squareOff: s, currency: c, month } = data;
  const name = monthLabel(month).split(" ")[0];

  if (s.done) {
    const from = s.done.moves.map((m) => m.name);
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span>
          {name} was squared off on {formatDate(s.done.at, { day: "numeric", month: "short" })}:{" "}
          <span className="text-foreground tabular-nums">{formatMoney(cents(s.done.total), c)}</span> moved to {s.done.target.name} from {from.length > 2 ? `${from.slice(0, 2).join(", ")} and ${from.length - 2} more` : from.join(" and ")}.
        </span>
        <button type="button" onClick={() => setUndoing(true)} className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline">Undo</button>
        <ConfirmAction
          open={undoing}
          onOpenChange={setUndoing}
          destructive={false}
          title={`Undo squaring off ${name}?`}
          description={<p>Every category goes back to the amount it had before, and {s.done.target.name} gives back the {formatMoney(cents(s.done.total), c)} it received.</p>}
          confirmLabel="Undo"
          onConfirm={async () => {
            try {
              await api("/api/budget/square-off", { method: "DELETE", body: { month } });
              toast.success(`${name} is back as it was.`);
              onChanged();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        />
      </p>
    );
  }
  if (!s.open || !s.candidates.length) return null;

  const last = new Date(`${month}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1);
  const daysLeft = Math.round((last.getTime() - new Date(new Date().toISOString().slice(0, 10)).getTime()) / 86_400_000);
  const left = s.candidates.reduce((t, x) => t + x.left, 0);
  const lead = data.isPast ? `${name} is over.` : daysLeft <= 1 ? `${name} ends today.` : `${name} ends in ${daysLeft} days.`;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-5 py-4 shadow-card">
      <p className="max-w-[62ch] text-sm">
        <span className="font-medium">{lead}</span>{" "}
        <span className="text-muted-foreground">
          {formatMoney(cents(left), c)} is left across {s.candidates.length} {s.candidates.length === 1 ? "category" : "categories"}. Square off to put it in {s.targets.find((t) => t.id === s.defaultTarget)?.name ?? "Savings"}.
        </span>
      </p>
      <Button variant="outline" onClick={() => setOpen(true)}>Square off…</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
          {open && <Picker data={data} onDone={() => { setOpen(false); onChanged(); }} onCancel={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Picker({ data, onDone, onCancel }: { data: Budget; onDone: () => void; onCancel: () => void }) {
  const { squareOff: s, currency: c, month } = data;
  const [picked, setPicked] = useState(() => new Set(s.candidates.map((x) => x.categoryId)));
  const [target, setTarget] = useState(s.defaultTarget ?? "");
  const [busy, setBusy] = useState(false);
  const total = s.candidates.filter((x) => picked.has(x.categoryId)).reduce((t, x) => t + x.left, 0);
  const targetName = s.targets.find((t) => t.id === target)?.name ?? "Savings";
  const all = picked.size === s.candidates.length;
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function submit() {
    setBusy(true);
    try {
      const r = await api<{ total: number; target: string }>("/api/budget/square-off", { body: { month, categoryIds: [...picked], ...(target ? { targetId: target } : {}) } });
      toast.success(`${formatMoney(cents(r.total), c)} moved to ${r.target}.`);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Square off {monthLabel(month)}</DialogTitle>
        <DialogDescription>
          Pick the categories to close. Each comes down to what it used, and what&apos;s left goes to {targetName}. Nothing moves between accounts.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{picked.size} of {s.candidates.length} picked</span>
        <button type="button" onClick={() => setPicked(all ? new Set() : new Set(s.candidates.map((x) => x.categoryId)))} className="cursor-pointer font-medium text-foreground underline-offset-4 hover:underline">
          {all ? "Clear all" : "Pick all"}
        </button>
      </div>
      <ul className="-mx-1 divide-y divide-border/70">
        {s.candidates.map((x) => {
          const on = picked.has(x.categoryId);
          return (
            <li key={x.categoryId}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-1 py-2.5 transition-colors hover:bg-muted/40">
                <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--brass)]" checked={on} onChange={() => toggle(x.categoryId)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{x.name}</span>
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {formatMoney(cents(x.spent), c)} of {formatMoney(cents(x.total), c)} spent{x.committed > 0.005 ? ` · ${formatMoney(cents(x.committed), c)} still due stays` : ""}
                  </span>
                </span>
                <span className={cn("text-sm tabular-nums", on ? "font-medium" : "text-muted-foreground line-through")}>{formatMoney(cents(x.left), c)}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {s.targets.length > 1 && (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">Put it in</span>
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>{s.targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      <DialogFooter className="items-center sm:justify-between">
        <p className="text-sm tabular-nums" aria-live="polite">
          {picked.size ? <><span className="font-medium">{formatMoney(cents(total), c)}</span> <span className="text-muted-foreground">goes to {targetName}</span></> : <span className="text-muted-foreground">Nothing picked</span>}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="button" disabled={busy || !picked.size} onClick={submit}>{busy ? "Squaring off…" : "Square off"}</Button>
        </div>
      </DialogFooter>
    </>
  );
}
