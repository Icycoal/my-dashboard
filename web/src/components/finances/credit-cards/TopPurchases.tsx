import { useState, useMemo } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { useShallow } from 'zustand/react/shallow';
import { formatCurrency, MONTH_NAMES } from '@/lib/finances/formatters';

type RangeOption = '30d' | '90d' | 'ytd' | 'all';

const RANGE_LABELS: Record<RangeOption, string> = {
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  ytd: 'This year',
  all: 'All time',
};

export default function TopPurchases() {
  const state = useFinanceStore(useShallow((s) => ({
    creditCards: s.creditCards,
    transactions: s.transactions,
  })));
  const [cardId, setCardId] = useState('all');
  const [range, setRange] = useState<RangeOption>('90d');
  const [limit, setLimit] = useState(10);

  const linkedCards = useMemo(
    () => (state.creditCards ?? []).filter(c => c.plaidAccountId),
    [state.creditCards],
  );

  const cardNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of linkedCards) if (c.plaidAccountId) m.set(c.plaidAccountId, c.name);
    return m;
  }, [linkedCards]);

  const purchases = useMemo(() => {
    if (cardNameById.size === 0) return [];

    const now = new Date();
    const cutoff = range === 'all' ? null
      : range === 'ytd' ? new Date(now.getFullYear(), 0, 1)
      : new Date(now.getFullYear(), now.getMonth(), now.getDate() - (range === '30d' ? 30 : 90));

    return state.transactions
      .filter(t => {
        if (!t.plaidAccountId || !cardNameById.has(t.plaidAccountId)) return false;
        if (cardId !== 'all' && t.plaidAccountId !== cardId) return false;
        if (t.amount >= 0) return false; // expenses only
        if (cutoff && new Date(t.year, t.month - 1, t.day) < cutoff) return false;
        return true;
      })
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
      .slice(0, limit);
  }, [state.transactions, cardId, range, limit, cardNameById]);

  if (cardNameById.size === 0) return null;

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium uppercase tracking-[0.08em] text-gray-500">Biggest Purchases</h2>
        <div className="flex flex-wrap gap-2">
          <select
            value={cardId}
            onChange={e => setCardId(e.target.value)}
            className="rounded-lg border border-white/[0.06] bg-gray-900 px-3 py-1.5 text-xs text-gray-300 focus:outline-none"
          >
            <option value="all">All linked cards</option>
            {linkedCards.map(c => (
              <option key={c.id} value={c.plaidAccountId}>{c.name}</option>
            ))}
          </select>
          <select
            value={range}
            onChange={e => setRange(e.target.value as RangeOption)}
            className="rounded-lg border border-white/[0.06] bg-gray-900 px-3 py-1.5 text-xs text-gray-300 focus:outline-none"
          >
            {(Object.entries(RANGE_LABELS) as [RangeOption, string][]).map(([v, label]) => (
              <option key={v} value={v}>{label}</option>
            ))}
          </select>
          <select
            value={limit}
            onChange={e => setLimit(Number(e.target.value))}
            className="rounded-lg border border-white/[0.06] bg-gray-900 px-3 py-1.5 text-xs text-gray-300 focus:outline-none"
          >
            {[10, 25, 50].map(n => (
              <option key={n} value={n}>Top {n}</option>
            ))}
          </select>
        </div>
      </div>

      {purchases.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/[0.08] px-5 py-8 text-center text-sm text-gray-600">
          No purchases in this range.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-gray-900/40">
          <div className="divide-y divide-white/[0.04]">
            {purchases.map((tx, i) => (
              <div key={tx.id} className="flex items-center justify-between px-5 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="w-5 flex-shrink-0 text-xs tabular-nums text-gray-600">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-gray-100">
                        {tx.description || tx.category}
                      </span>
                      <span className="flex-shrink-0 rounded-full border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-gray-400">
                        {cardNameById.get(tx.plaidAccountId!)}
                      </span>
                    </div>
                    <span className="text-xs text-gray-500">
                      {tx.category} · {MONTH_NAMES[tx.month - 1]} {tx.day}, {tx.year}
                    </span>
                  </div>
                </div>
                <span className="flex-shrink-0 text-sm font-semibold tabular-nums text-red-400">
                  −{formatCurrency(Math.abs(tx.amount))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
