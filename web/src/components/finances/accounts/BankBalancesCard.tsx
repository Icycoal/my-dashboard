'use client';

import { useState } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { useShallow } from 'zustand/react/shallow';
import { generateId } from '@/lib/finances/formatters';
import type { ManualAccount } from '@/lib/finances-types';

function fmt(n: number) {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const parseAmount = (s: string) => parseFloat(s.replace(/[$,]/g, ''));

const inputClass =
  'rounded-md border border-white/[0.08] bg-gray-950/60 px-2 py-1 text-sm tabular-nums text-gray-100 focus:border-white/20 focus:outline-none';

/**
 * Every bank balance in one place: checking/savings from Plaid (as of the last
 * sync) plus hand-tracked banks with no Plaid connection. Manual balances are
 * part of the cash figure the cash-flow and net-worth pages run from.
 */
export default function BankBalancesCard() {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const state = useFinanceStore(useShallow((s) => ({
    plaidAccounts: s.plaidAccounts,
    manualAccounts: s.manualAccounts,
  })));
  const manual = state.manualAccounts ?? [];

  const linked = (state.plaidAccounts ?? []).flatMap((inst) =>
    inst.accounts
      .filter((a) => a.type === 'depository')
      .map((a) => ({ ...a, institutionName: inst.institutionName })),
  );

  const linkedTotal = linked.reduce((s, a) => s + (a.balance ?? 0), 0);
  const manualTotal = manual.reduce((s, a) => s + a.balance, 0);

  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBalance, setNewBalance] = useState('');

  function addAccount(e: React.FormEvent) {
    e.preventDefault();
    const balance = parseAmount(newBalance);
    if (!newName.trim() || isNaN(balance)) return;
    dispatch({
      type: 'ADD_MANUAL_ACCOUNT',
      account: { id: generateId(), name: newName.trim(), balance: Math.round(balance * 100) / 100, updatedAt: todayISO() },
    });
    setNewName('');
    setNewBalance('');
    setAdding(false);
  }

  return (
    <div className="rounded-xl border border-white/[0.06] bg-gray-900/40">
      <div className="flex items-end justify-between border-b border-white/[0.06] px-5 py-4">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-gray-500">Total cash</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-gray-50">{fmt(linkedTotal + manualTotal)}</div>
        </div>
        <button
          onClick={() => setAdding((v) => !v)}
          className="rounded-lg border border-white/[0.08] px-3.5 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100"
        >
          + Add bank
        </button>
      </div>

      {adding && (
        <form onSubmit={addAccount} className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-5 py-3">
          <input
            autoFocus
            placeholder="Bank name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className={`${inputClass} min-w-0 flex-1`}
          />
          <input
            placeholder="Balance"
            inputMode="decimal"
            value={newBalance}
            onChange={(e) => setNewBalance(e.target.value)}
            className={`${inputClass} w-32`}
          />
          <button type="submit" className="rounded-md bg-white px-3 py-1 text-sm font-medium text-gray-950 hover:bg-gray-100">
            Add
          </button>
        </form>
      )}

      <div className="divide-y divide-white/[0.04]">
        {linked.map((a) => (
          <div key={a.id} className="flex items-center justify-between px-5 py-3">
            <div className="min-w-0">
              <div className="truncate text-sm text-gray-100">
                {a.institutionName} · {a.name}{a.mask ? ` ····${a.mask}` : ''}
              </div>
              <div className="text-xs text-gray-600">
                <span className="capitalize">{a.subtype ?? a.type}</span> · Plaid
              </div>
            </div>
            <span className="text-sm font-semibold tabular-nums text-gray-100">
              {a.balance != null ? fmt(a.balance) : <span className="font-normal text-gray-600">sync to load</span>}
            </span>
          </div>
        ))}
        {manual.map((a) => (
          <ManualAccountRow key={a.id} account={a} />
        ))}
        {linked.length === 0 && manual.length === 0 && (
          <div className="px-5 py-4 text-sm text-gray-500">No bank accounts yet — add one above.</div>
        )}
      </div>
    </div>
  );
}

function ManualAccountRow({ account }: { account: ManualAccount }) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const [mode, setMode] = useState<'view' | 'edit' | 'deposit'>('view');
  const [draft, setDraft] = useState('');

  function save(balance: number) {
    dispatch({
      type: 'EDIT_MANUAL_ACCOUNT',
      account: { ...account, balance: Math.round(balance * 100) / 100, updatedAt: todayISO() },
    });
  }

  function commit() {
    const n = parseAmount(draft);
    if (!isNaN(n)) save(mode === 'deposit' ? account.balance + n : n);
    setMode('view');
  }

  return (
    <div className="group flex flex-wrap items-center justify-between gap-2 px-5 py-3">
      <div className="min-w-0">
        <div className="truncate text-sm text-gray-100">{account.name}</div>
        <div className="text-xs text-gray-600">Manual · updated {account.updatedAt}</div>
      </div>
      {mode === 'view' ? (
        <div className="flex items-center gap-3">
          <button
            onClick={() => { setDraft(''); setMode('deposit'); }}
            className="text-xs text-gray-500 transition-colors hover:text-gray-200"
          >
            + Add money
          </button>
          <button
            onClick={() => { setDraft(account.balance.toString()); setMode('edit'); }}
            title="Click to set balance"
            className="text-sm font-semibold tabular-nums text-gray-100 hover:text-white"
          >
            {fmt(account.balance)}
          </button>
          <button
            onClick={() => dispatch({ type: 'DELETE_MANUAL_ACCOUNT', id: account.id })}
            aria-label={`Remove ${account.name}`}
            className="text-sm text-gray-700 transition-colors hover:text-red-400"
          >
            ×
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">{mode === 'deposit' ? 'Add amount' : 'New balance'}</span>
          <input
            autoFocus
            inputMode="decimal"
            value={draft}
            placeholder={mode === 'deposit' ? '-50 to withdraw' : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setMode('view');
            }}
            className={`${inputClass} w-32`}
          />
        </div>
      )}
    </div>
  );
}
