"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ShieldAlert } from "lucide-react";
import { api } from "@/lib/client";
import { formatMoney } from "@/lib/currencies";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface BalanceAccount {
  id: string;
  name: string;
  currency: string;
  currentBalance: string | number;
  accountType: string;
}

/** Cards and loans carry what's owed as a negative balance; here it's typed as an amount owed. */
const owes = (type: string) => type === "CREDIT_CARD" || type === "LOAN";

/**
 * Sets an account's balance by hand. It never overwrites anything: the
 * difference goes in the ledger as an adjustment flagged "Balance edited",
 * with the user's reason, after they confirm with their password.
 */
export function EditBalanceDialog({ account, open, onOpenChange, onDone }: { account: BalanceAccount | null; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && account && <BalanceForm key={account.id} account={account} onDone={() => { onOpenChange(false); onDone(); }} onCancel={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function BalanceForm({ account, onDone, onCancel }: { account: BalanceAccount; onDone: () => void; onCancel: () => void }) {
  const current = Number(account.currentBalance);
  const card = owes(account.accountType);
  // What the user types: the balance, or for a card the amount owed.
  const shown = (balance: number) => (card ? -balance : balance);
  const [value, setValue] = useState(String(Math.round(shown(current) * 100) / 100));
  const [comment, setComment] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const typed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(typed);
  const next = valid ? Math.round(shown(typed) * 100) / 100 : current;
  const delta = Math.round((next - current) * 100) / 100;
  const m = (n: number) => formatMoney(n, account.currency);
  const ready = valid && delta !== 0 && comment.trim().length >= 3 && password.length > 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounts/${account.id}/balance`, { body: { balance: next, comment: comment.trim(), password } });
      toast.success(`${account.name} is now ${m(shown(next))}${card ? " owed" : ""}. The edit is flagged in the ledger.`);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Edit {account.name}&apos;s balance</DialogTitle>
        <DialogDescription>
          For when the balance here doesn&apos;t match the bank. Nothing is overwritten: the difference is added to the ledger today as an adjustment, flagged as edited by hand, with your reason.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-1.5">
        <Label htmlFor="eb-amount">{card ? "Amount owed now" : "Balance now"} ({account.currency})</Label>
        <Input id="eb-amount" type="number" inputMode="decimal" step="0.01" autoFocus required value={value} onChange={(e) => setValue(e.target.value)} className="h-10 text-lg font-medium tabular-nums" />
        <p className="text-xs text-muted-foreground tabular-nums">
          It&apos;s {m(shown(current))}{card ? " owed" : ""} in VAULT.{" "}
          {valid && delta !== 0 ? (
            <span className="text-foreground">
              Adjustment of {delta > 0 ? "+" : "−"}{m(Math.abs(delta))}
              {card ? (delta > 0 ? " (less owed)" : " (more owed)") : ""}.
            </span>
          ) : valid ? (
            "Type the balance your bank shows."
          ) : null}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="eb-why">Why are you changing it?</Label>
        <textarea
          id="eb-why"
          required
          minLength={3}
          maxLength={300}
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="e.g. Bank charges I didn't log; matched to the 31 Dec statement"
          className="w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <p className="text-xs text-muted-foreground">Shown next to the entry in the ledger.</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="eb-password">Your password</Label>
        <PasswordInput id="eb-password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} aria-describedby={error ? "eb-error" : undefined} />
      </div>

      {error && (
        <p id="eb-error" role="alert" className="flex items-start gap-2 rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !ready} className={cn(!ready && "opacity-60")}>{busy ? "Checking…" : "Edit balance"}</Button>
      </DialogFooter>
    </form>
  );
}
