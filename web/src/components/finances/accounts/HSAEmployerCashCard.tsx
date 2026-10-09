'use client';

import { useState } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { useShallow } from 'zustand/react/shallow';

function fmt(n: number) {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

export default function HSAEmployerCashCard() {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const state = useFinanceStore(useShallow((s) => ({
    hsaEmployerCashBalance: s.hsaEmployerCashBalance,
    hsaEmployerCashPerCheck: s.hsaEmployerCashPerCheck,
  })));
  const balance = state.hsaEmployerCashBalance ?? 0;
  const perCheck = state.hsaEmployerCashPerCheck ?? 0;

  const [editingBalance, setEditingBalance] = useState(false);
  const [balanceDraft, setBalanceDraft] = useState(balance.toString());
  const [editingPerCheck, setEditingPerCheck] = useState(false);
  const [perCheckDraft, setPerCheckDraft] = useState(perCheck.toString());

  function commitBalance() {
    const next = parseFloat(balanceDraft.replace(/[$,]/g, ''));
    if (!isNaN(next) && next >= 0) {
      dispatch({ type: 'SET_HSA_EMPLOYER_CASH_BALANCE', balance: next });
    }
    setEditingBalance(false);
  }

  function commitPerCheck() {
    const next = parseFloat(perCheckDraft.replace(/[$,]/g, ''));
    if (!isNaN(next) && next >= 0) {
      dispatch({ type: 'SET_HSA_EMPLOYER_CASH_PER_CHECK', amount: next });
    }
    setEditingPerCheck(false);
  }

  function addPaycheck() {
    dispatch({ type: 'SET_HSA_EMPLOYER_CASH_BALANCE', balance: Math.round((balance + perCheck) * 100) / 100 });
  }

  return (
    <div className="rounded-xl border border-white/[0.06] bg-gray-900/40 p-5">
      <div className="flex items-start justify-between">
        <div>
          <div className="font-medium text-gray-100">HSA Employer Match</div>
          <div className="mt-1 text-sm text-gray-500">Uninvested cash · separate from your invested HSA</div>
        </div>
      </div>

      <div className="mt-4 flex items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-gray-500">Balance</div>
          {editingBalance ? (
            <input
              autoFocus
              type="number"
              step="0.01"
              value={balanceDraft}
              onChange={(e) => setBalanceDraft(e.target.value)}
              onBlur={commitBalance}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitBalance();
                if (e.key === 'Escape') { setBalanceDraft(balance.toString()); setEditingBalance(false); }
              }}
              className="mt-1 w-32 rounded-md border border-white/[0.08] bg-gray-950/60 px-2 py-1 text-2xl font-semibold tabular-nums text-gray-100 focus:border-white/20 focus:outline-none"
            />
          ) : (
            <button
              onClick={() => { setBalanceDraft(balance.toString()); setEditingBalance(true); }}
              title="Click to edit"
              className="mt-1 block text-2xl font-semibold tabular-nums text-gray-50 transition-colors hover:text-white"
            >
              {fmt(balance)}
            </button>
          )}
        </div>

        <button
          onClick={addPaycheck}
          title="Adding a paycheck in Cash Flow already does this automatically — use this only if you didn't log that paycheck there."
          className="rounded-lg border border-white/[0.08] px-3.5 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100"
        >
          + Add paycheck ({fmt(perCheck)})
        </button>
      </div>

      <div className="mt-2 text-[11px] text-gray-600">
        Auto-adds {fmt(perCheck)} whenever you record a paycheck in Cash Flow.
      </div>

      <div className="mt-3 text-xs text-gray-600">
        {editingPerCheck ? (
          <span className="inline-flex items-center gap-1">
            <input
              autoFocus
              type="number"
              step="0.01"
              value={perCheckDraft}
              onChange={(e) => setPerCheckDraft(e.target.value)}
              onBlur={commitPerCheck}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitPerCheck();
                if (e.key === 'Escape') { setPerCheckDraft(perCheck.toString()); setEditingPerCheck(false); }
              }}
              className="w-20 rounded-md border border-white/[0.08] bg-gray-950/60 px-1.5 py-0.5 text-xs tabular-nums text-gray-100 focus:border-white/20 focus:outline-none"
            />
            <span>per paycheck</span>
          </span>
        ) : (
          <button
            onClick={() => { setPerCheckDraft(perCheck.toString()); setEditingPerCheck(true); }}
            className="underline decoration-dotted underline-offset-2 hover:text-gray-300"
          >
            {fmt(perCheck)} per paycheck — click to change
          </button>
        )}
      </div>
    </div>
  );
}
