import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useFinanceStore } from '@/lib/financeStore';
import { useShallow } from 'zustand/react/shallow';
import { formatCurrency, MONTH_FULL_NAMES } from '@/lib/finances/formatters';
import { getDailyBudgetSummary } from '@/lib/finances/calculations';
import type { Transaction } from '@/lib/finances-types';
import SummaryCard from '@/components/finances/common/SummaryCard';

const navBtn =
  'rounded-lg border border-white/[0.08] px-2.5 py-1.5 text-sm text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100';

export default function TravelSplit() {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const state = useFinanceStore(useShallow((s) => ({
    creditCards: s.creditCards,
    transactions: s.transactions,
    spendBudgetOverride: s.spendBudgetOverride,
  })));

  const now = useMemo(() => new Date(), []);
  const [sel, setSel] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const isCurrent = sel.year === now.getFullYear() && sel.month === now.getMonth() + 1;
  const monthLabel = `${MONTH_FULL_NAMES[sel.month - 1]} ${sel.year}`;

  function step(delta: number) {
    setSel(({ year, month }) => {
      const idx = year * 12 + (month - 1) + delta;
      return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
    });
  }

  const summary = useMemo(() => getDailyBudgetSummary(state, sel, now), [state, sel, now]);

  // Same card attribution as getDailyBudgetSummary: only expense transactions
  // on a Plaid account linked to a credit card count toward the daily budget.
  const acctToCard = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    state.creditCards.forEach(c => { if (c.plaidAccountId) m.set(c.plaidAccountId, { id: c.id, name: c.name }); });
    return m;
  }, [state.creditCards]);

  const rows = useMemo(() => {
    return state.transactions
      .filter(t => {
        if (t.category === 'Transfer' || t.amount >= 0) return false;
        if (t.year !== sel.year || t.month !== sel.month) return false;
        return !!(t.plaidAccountId && acctToCard.has(t.plaidAccountId));
      })
      .map(t => ({ tx: t, card: acctToCard.get(t.plaidAccountId!)! }))
      .sort((a, b) => b.tx.day - a.tx.day || Math.abs(b.tx.amount) - Math.abs(a.tx.amount));
  }, [state.transactions, acctToCard, sel]);

  function toggle(tx: Transaction) {
    dispatch({ type: 'UPDATE_TRANSACTION', transaction: { ...tx, isTravel: !tx.isTravel } });
  }

  return (
    <div className="space-y-8">
      <div>
        <Link href="/finances/analytics" className="text-xs font-medium text-gray-500 transition-colors hover:text-gray-300">
          ← Daily Budget
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-gray-50">Split Transactions</h1>
        <p className="mt-1 text-sm text-gray-500">
          Tag each card charge as Everyday or Travel. Set the Day-to-Day and Travel budget amounts on each
          card (Credit Cards → Edit) — this page just controls which bucket each transaction counts against.
        </p>
      </div>

      {/* Month navigation */}
      <div className="flex items-center gap-3">
        <button onClick={() => step(-1)} className={navBtn} aria-label="Previous month">‹</button>
        <span className="min-w-[150px] text-center text-sm font-medium text-gray-200">{monthLabel}</span>
        <button onClick={() => step(1)} className={navBtn} aria-label="Next month">›</button>
        {!isCurrent && (
          <button
            onClick={() => setSel({ year: now.getFullYear(), month: now.getMonth() + 1 })}
            className="text-xs font-medium text-blue-400 transition-colors hover:text-blue-300"
          >
            This month
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard title="Day-to-Day Budget" value={formatCurrency(summary.totalBudget)} subtitle="from your credit cards" color="blue" />
        <SummaryCard title="Everyday Spent" value={formatCurrency(summary.spent)} subtitle="counts toward daily budget" color="red" />
        <SummaryCard title="Travel Budget" value={formatCurrency(summary.travelBudgetTotal)} subtitle="from your credit cards" color="purple" />
        <SummaryCard title="Travel Spent" value={formatCurrency(summary.travelSpent)} subtitle="excluded from daily budget" color="purple" />
      </div>

      {rows.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.06] bg-gray-900/40 px-5 py-16 text-center text-sm text-gray-500">
          No card charges in {monthLabel}.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-gray-900/40">
          <div className="divide-y divide-white/[0.04]">
            {rows.map(({ tx, card }) => (
              <div key={tx.id} className="flex items-center justify-between px-5 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-gray-100">{tx.description || tx.category}</span>
                    <span className="rounded-full border border-white/[0.08] px-1.5 py-0.5 text-[10px] text-gray-500">
                      {card.name}
                    </span>
                  </div>
                  <span className="text-xs text-gray-500">{MONTH_FULL_NAMES[tx.month - 1]} {tx.day}</span>
                </div>
                <div className="flex flex-shrink-0 items-center gap-3">
                  <span className="text-sm font-semibold tabular-nums text-red-400">
                    {formatCurrency(Math.abs(tx.amount))}
                  </span>
                  <div className="flex overflow-hidden rounded-lg border border-white/[0.08]">
                    <button
                      onClick={() => tx.isTravel && toggle(tx)}
                      className={`px-2.5 py-1 text-xs font-medium transition-colors ${
                        !tx.isTravel ? 'bg-white text-gray-950' : 'text-gray-400 hover:text-gray-200'
                      }`}
                    >
                      Everyday
                    </button>
                    <button
                      onClick={() => !tx.isTravel && toggle(tx)}
                      className={`px-2.5 py-1 text-xs font-medium transition-colors ${
                        tx.isTravel ? 'bg-violet-500 text-white' : 'text-gray-400 hover:text-gray-200'
                      }`}
                    >
                      Travel
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
