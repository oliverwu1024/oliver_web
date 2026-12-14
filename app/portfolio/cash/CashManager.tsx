"use client";

import { useActionState, useState, useTransition } from "react";
import { fmtMoney } from "@/lib/portfolio/format";
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  type ActionState,
  type CashRow,
} from "@/lib/portfolio/cash-shared";
import { addAccount, deleteAccount, updateAccount } from "./actions";

const input =
  "w-full px-3 py-2 text-sm rounded-lg bg-surface-2/60 border border-foreground/10 focus:border-accent focus:outline-none";
const btn = "px-3 py-2 text-sm rounded-lg transition-colors disabled:opacity-50";

function money(amount: number, currency: string) {
  return amount.toLocaleString("en-US", { style: "currency", currency, currencyDisplay: "code" });
}

function AccountFields({ a }: { a?: CashRow }) {
  return (
    <>
      <label className="text-xs text-muted space-y-1">
        <span>Bank *</span>
        <input name="bank" required maxLength={60} defaultValue={a?.bank} placeholder="CommBank" className={input} />
      </label>
      <label className="text-xs text-muted space-y-1">
        <span>Account name</span>
        <input name="name" maxLength={60} defaultValue={a?.name} placeholder="NetBank Saver" className={input} />
      </label>
      <label className="text-xs text-muted space-y-1">
        <span>Type</span>
        <select name="type" defaultValue={a?.type ?? "Everyday"} className={input}>
          {ACCOUNT_TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted space-y-1">
        <span>Currency</span>
        <select name="currency" defaultValue={a?.currency ?? "AUD"} className={input}>
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted space-y-1">
        <span>Balance *</span>
        <input
          name="amount"
          required
          inputMode="decimal"
          defaultValue={a?.amount}
          placeholder="12,000"
          className={`${input} tabular-nums`}
        />
      </label>
      <label className="text-xs text-muted space-y-1 sm:col-span-2 lg:col-span-1">
        <span>Note</span>
        <input name="note" maxLength={200} defaultValue={a?.note} placeholder="optional" className={input} />
      </label>
    </>
  );
}

function Status({ state }: { state: ActionState }) {
  if (!state.message) return null;
  return (
    <p role="status" className={`text-sm ${state.ok ? "text-gain" : "text-loss"}`}>
      {state.ok ? "✓ " : "⚠ "}
      {state.message}
    </p>
  );
}

function AddForm() {
  const [state, action, pending] = useActionState(addAccount, { ok: true });
  return (
    <form
      action={action}
      // Reset the fields after a successful add by remounting via key below.
      className="p-6 rounded-2xl bg-surface border border-foreground/5 space-y-4"
    >
      <h2 className="text-sm font-mono text-muted uppercase tracking-wider">Add account</h2>
      <div className="grid sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <AccountFields />
      </div>
      <div className="flex items-center gap-4">
        <button disabled={pending} className={`${btn} bg-accent text-white hover:opacity-90`}>
          {pending ? "Adding…" : "Add account"}
        </button>
        <Status state={state} />
      </div>
    </form>
  );
}

function EditRow({ a, onDone }: { a: CashRow; onDone: () => void }) {
  const [state, action, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const res = await updateAccount(prev, fd);
    if (res.ok) onDone();
    return res;
  }, { ok: true });
  return (
    <li className="p-4 rounded-xl bg-surface-2/40 border border-accent/30">
      <form action={action} className="space-y-3">
        <input type="hidden" name="id" value={a.id} />
        <div className="grid sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <AccountFields a={a} />
        </div>
        <div className="flex items-center gap-2">
          <button disabled={pending} className={`${btn} bg-accent text-white hover:opacity-90`}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={onDone} className={`${btn} text-muted hover:text-foreground`}>
            Cancel
          </button>
          <Status state={state} />
        </div>
      </form>
    </li>
  );
}

function ViewRow({
  a,
  total,
  onEdit,
  currency,
  perUsd,
}: {
  a: CashRow;
  total: number;
  onEdit: () => void;
  currency: string;
  perUsd: number;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <li className="p-4 rounded-xl bg-surface-2/40 border border-foreground/5 flex flex-wrap items-center gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1">
        <div className="font-medium truncate">
          {a.bank}
          {a.name && <span className="text-muted font-normal"> · {a.name}</span>}
        </div>
        <div className="text-xs text-muted">
          {a.type}
          {a.note && ` · ${a.note}`} · updated {new Date(a.updatedAt).toLocaleDateString("en-AU")}
        </div>
      </div>
      <div className="text-right tabular-nums">
        <div className="font-semibold">{money(a.amount, a.currency)}</div>
        <div className="text-xs text-muted">
          {a.currency !== currency && (a.valueUsd != null ? `≈ ${fmtMoney(a.valueUsd * perUsd, currency)} · ` : "no FX rate · ")}
          {a.valueUsd != null && total > 0 ? `${((a.valueUsd / total) * 100).toFixed(1)}%` : ""}
        </div>
      </div>
      <div className="flex gap-1">
        {confirming ? (
          <>
            <button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await deleteAccount(a.id);
                  if (!res.ok) setError(res.message);
                })
              }
              className={`${btn} bg-loss text-white`}
            >
              {pending ? "Deleting…" : "Confirm delete"}
            </button>
            <button onClick={() => setConfirming(false)} className={`${btn} text-muted hover:text-foreground`}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button onClick={onEdit} className={`${btn} text-muted hover:text-foreground`}>Edit</button>
            <button onClick={() => setConfirming(true)} className={`${btn} text-muted hover:text-loss`}>Delete</button>
          </>
        )}
      </div>
      {error && <p className="w-full text-sm text-loss">⚠ {error}</p>}
    </li>
  );
}

export default function CashManager({
  accounts,
  totalUsd,
  currency,
  perUsd,
}: {
  accounts: CashRow[];
  totalUsd: number;
  currency: string;
  perUsd: number;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  // Remount the add form after the list grows, which clears its fields.
  return (
    <>
      <AddForm key={accounts.length} />
      <section className="p-6 rounded-2xl bg-surface border border-foreground/5">
        <h2 className="text-sm font-mono text-muted uppercase tracking-wider mb-4">
          Accounts <span className="text-foreground/60">({accounts.length})</span>
        </h2>
        {accounts.length === 0 ? (
          <p className="text-sm text-muted">No accounts yet. Add your first one above.</p>
        ) : (
          <ul className="space-y-3">
            {[...accounts]
              .sort((x, y) => (y.valueUsd ?? 0) - (x.valueUsd ?? 0))
              .map((a) =>
                editing === a.id ? (
                  <EditRow key={a.id} a={a} onDone={() => setEditing(null)} />
                ) : (
                  <ViewRow key={a.id} a={a} total={totalUsd} onEdit={() => setEditing(a.id)} currency={currency} perUsd={perUsd} />
                ),
              )}
          </ul>
        )}
      </section>
    </>
  );
}
