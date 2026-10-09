import { useState } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { useShallow } from 'zustand/react/shallow';
import { formatCurrency, MONTH_NAMES, generateId } from '@/lib/finances/formatters';
import type { DailyBalanceEntry, CalendarEvent } from '@/lib/finances/calculations';
import type { Transaction, Paycheck } from '@/lib/finances-types';
import Modal from '@/components/finances/common/Modal';
import AddTransactionForm from './AddTransactionForm';
import AddPaycheckForm from './AddPaycheckForm';
import DayOverrideForm from './DayOverrideForm';
import EditDayBillForm from './EditDayBillForm';

interface Props {
  open: boolean;
  onClose: () => void;
  year: number;
  month: number;
  day: number;
  entry?: DailyBalanceEntry;
}

type FormMode =
  | { kind: 'add' }
  | { kind: 'edit-tx'; tx: Transaction }
  | { kind: 'edit-paycheck'; paycheck: Paycheck }
  | { kind: 'edit-override'; sourceKey: string; label: string; amount: number; overrideId?: string }
  | { kind: 'edit-bill'; cardId: string; cardName: string; billedAmount: number; spentAmount: number; hasBill: boolean }
  | null;

// A bill's due date falls on the card's dueDate day, but it bills the *previous*
// month's statement — mirrors the lookup in calculateForwardBalances.
function billPeriodFor(year: number, month: number): { billYear: number; billMonth: number } {
  return month === 1 ? { billYear: year - 1, billMonth: 12 } : { billYear: year, billMonth: month - 1 };
}

export default function DayDetailModal({ open, onClose, year, month, day, entry }: Props) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const state = useFinanceStore(useShallow((s) => ({
    transactions: s.transactions,
    paychecks: s.paychecks,
    creditCards: s.creditCards,
    monthlyBills: s.monthlyBills,
  })));
  const [formMode, setFormMode] = useState<FormMode>(null);

  const events = entry?.events ?? [];

  function closeForm() {
    setFormMode(null);
  }

  // Only one dialog is ever open at a time: while adding/editing, the day-list
  // dialog is unmounted so the form's own <dialog> doesn't stack on top of it.
  if (formMode?.kind === 'add') {
    return <AddTransactionForm open onClose={closeForm} defaultMonth={month} defaultDay={day} />;
  }
  if (formMode?.kind === 'edit-tx') {
    return <AddTransactionForm open onClose={closeForm} editTransaction={formMode.tx} />;
  }
  if (formMode?.kind === 'edit-paycheck') {
    return <AddPaycheckForm open onClose={closeForm} editPaycheck={formMode.paycheck} />;
  }
  if (formMode?.kind === 'edit-override') {
    return (
      <DayOverrideForm
        open
        onClose={closeForm}
        year={year}
        month={month}
        day={day}
        sourceKey={formMode.sourceKey}
        label={formMode.label}
        amount={formMode.amount}
        overrideId={formMode.overrideId}
      />
    );
  }
  if (formMode?.kind === 'edit-bill') {
    return (
      <EditDayBillForm
        open
        onClose={closeForm}
        year={year}
        month={month}
        cardId={formMode.cardId}
        cardName={formMode.cardName}
        billedAmount={formMode.billedAmount}
        spentAmount={formMode.spentAmount}
        hasBill={formMode.hasBill}
      />
    );
  }

  function openEdit(ev: CalendarEvent) {
    if (ev.txId) {
      const tx = state.transactions.find(t => t.id === ev.txId);
      if (tx) setFormMode({ kind: 'edit-tx', tx });
      return;
    }
    if (ev.paycheckId) {
      const p = state.paychecks.find(p => p.id === ev.paycheckId);
      if (p) setFormMode({ kind: 'edit-paycheck', paycheck: p });
      return;
    }
    if (ev.ccCardId) {
      const card = state.creditCards.find(c => c.id === ev.ccCardId);
      const { billYear, billMonth } = billPeriodFor(year, month);
      const bill = state.monthlyBills.find(b => b.cardId === ev.ccCardId && b.year === billYear && b.month === billMonth);
      setFormMode({
        kind: 'edit-bill',
        cardId: ev.ccCardId,
        cardName: card?.name ?? ev.label,
        billedAmount: bill?.billedAmount ?? Math.abs(ev.amount),
        spentAmount: bill?.spentAmount ?? 0,
        hasBill: !!bill,
      });
      return;
    }
    if (ev.sourceKey) {
      setFormMode({ kind: 'edit-override', sourceKey: ev.sourceKey, label: ev.label, amount: ev.amount, overrideId: ev.overrideId });
    }
  }

  function quickDelete(ev: CalendarEvent) {
    if (ev.txId) {
      dispatch({ type: 'DELETE_TRANSACTION', id: ev.txId });
      return;
    }
    if (ev.paycheckId) {
      dispatch({ type: 'DELETE_PAYCHECK', id: ev.paycheckId });
      return;
    }
    if (ev.ccCardId) {
      const { billYear, billMonth } = billPeriodFor(year, month);
      const existing = state.monthlyBills.find(b => b.cardId === ev.ccCardId && b.year === billYear && b.month === billMonth);
      if (existing) {
        dispatch({ type: 'DELETE_BILL', cardId: ev.ccCardId, year: billYear, month: billMonth });
      } else {
        // No bill recorded yet (this was a budget-estimate fallback) — record an
        // explicit $0 bill so the estimate stops showing for this one month.
        dispatch({ type: 'SET_BILL', bill: { cardId: ev.ccCardId, year: billYear, month: billMonth, billedAmount: 0, spentAmount: 0 } });
      }
      return;
    }
    if (ev.sourceKey) {
      dispatch({
        type: 'SET_DAY_OVERRIDE',
        override: { id: ev.overrideId ?? generateId(), year, month, day, sourceKey: ev.sourceKey, skip: true },
      });
    }
  }

  function restore(ev: CalendarEvent) {
    if (ev.overrideId) dispatch({ type: 'DELETE_DAY_OVERRIDE', id: ev.overrideId });
  }

  return (
    <Modal open={open} onClose={onClose} title={`${MONTH_NAMES[month - 1]} ${day}, ${year}`}>
      <div className="space-y-4">
        {entry && (
          <div className="flex items-baseline justify-between rounded-lg border border-white/[0.06] bg-gray-950/60 px-3.5 py-2.5">
            <span className="text-xs font-medium uppercase tracking-[0.06em] text-gray-500">End-of-day balance</span>
            <span className="text-sm font-semibold tabular-nums text-gray-100">{formatCurrency(entry.balance)}</span>
          </div>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-medium uppercase tracking-[0.06em] text-gray-500">Events</h3>
            <button
              onClick={() => setFormMode({ kind: 'add' })}
              className="rounded-md px-2 py-1 text-xs font-medium text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100"
            >
              + Add Transaction
            </button>
          </div>

          {events.length === 0 ? (
            <p className="rounded-lg border border-white/[0.06] bg-gray-950/40 px-3.5 py-3 text-xs text-gray-600">
              Nothing scheduled on this day.
            </p>
          ) : (
            <div className="overflow-hidden rounded-lg border border-white/[0.06]">
              <div className="divide-y divide-white/[0.04]">
                {events.map((ev, idx) => {
                  const editable = !!(ev.txId || ev.paycheckId || ev.ccCardId || ev.sourceKey);
                  return (
                    <div key={idx} className="group flex items-center justify-between px-3.5 py-2.5">
                      <div className="flex items-center gap-2">
                        <div className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${
                          ev.skipped ? 'bg-gray-700' : ev.amount < 0 ? 'bg-red-400' : 'bg-emerald-400'
                        }`} />
                        <div>
                          <div className={`text-sm ${ev.skipped ? 'text-gray-600 line-through' : 'text-gray-100'}`}>{ev.label}</div>
                          {ev.skipped && <div className="text-[10px] uppercase tracking-wide text-gray-600">Skipped</div>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {!ev.skipped && (
                          <span className={`text-sm font-semibold tabular-nums ${ev.amount < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                            {ev.amount < 0 ? '−' : '+'}{formatCurrency(Math.abs(ev.amount))}
                          </span>
                        )}
                        {ev.skipped ? (
                          <button onClick={() => restore(ev)} className="text-xs text-gray-500 transition-colors hover:text-gray-200">
                            Restore
                          </button>
                        ) : editable && (
                          <>
                            <button
                              onClick={() => openEdit(ev)}
                              className="text-xs text-gray-500 opacity-0 transition-opacity hover:text-gray-200 group-hover:opacity-100"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => quickDelete(ev)}
                              className="text-sm text-gray-700 opacity-0 transition-opacity hover:text-red-400 group-hover:opacity-100"
                              aria-label="Delete"
                            >
                              ×
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
