import { useState, useEffect } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { generateId, MONTH_NAMES } from '@/lib/finances/formatters';
import Modal from '@/components/finances/common/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
  year: number;
  month: number;
  day: number;
  sourceKey: string;
  label: string;
  /** Current effective signed amount (positive = income, negative = expense). */
  amount: number;
  overrideId?: string;
}

const inputClass = 'mt-1.5 w-full rounded-lg border border-white/[0.08] bg-gray-950/60 px-3.5 py-2 text-sm text-gray-100 placeholder:text-gray-600 transition-colors focus:border-white/20 focus:outline-none focus:ring-2 focus:ring-white/5';
const labelClass = 'block text-xs font-medium uppercase tracking-[0.06em] text-gray-500';

export default function DayOverrideForm({ open, onClose, year, month, day, sourceKey, label, amount, overrideId }: Props) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const isIncome = amount >= 0;
  const [amountInput, setAmountInput] = useState(Math.abs(amount).toString());

  useEffect(() => {
    if (open) setAmountInput(Math.abs(amount).toString());
  }, [open, amount]);

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseFloat(amountInput);
    if (isNaN(parsed)) return;
    dispatch({
      type: 'SET_DAY_OVERRIDE',
      override: {
        id: overrideId ?? generateId(),
        year,
        month,
        day,
        sourceKey,
        amount: isIncome ? parsed : -parsed,
        skip: false,
      },
    });
    onClose();
  }

  function handleSkip() {
    dispatch({
      type: 'SET_DAY_OVERRIDE',
      override: { id: overrideId ?? generateId(), year, month, day, sourceKey, skip: true },
    });
    onClose();
  }

  function handleReset() {
    if (overrideId) dispatch({ type: 'DELETE_DAY_OVERRIDE', id: overrideId });
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title={`Edit ${label}`}>
      <form onSubmit={handleSave} className="space-y-4">
        <p className="text-xs text-gray-500">
          This only changes {MONTH_NAMES[month - 1]} {day}, {year} — the recurring schedule is unaffected.
        </p>
        <div>
          <label className={labelClass}>Amount ({isIncome ? 'income' : 'expense'})</label>
          <input
            type="number"
            step="0.01"
            value={amountInput}
            onChange={e => setAmountInput(e.target.value)}
            className={inputClass}
            autoFocus
          />
        </div>
        <div className="flex items-center justify-between pt-2">
          <div className="flex gap-2">
            <button type="button" onClick={handleSkip} className="rounded-lg px-3.5 py-2 text-sm font-medium text-amber-400 transition-colors hover:bg-amber-500/10">
              Skip this day
            </button>
            {overrideId && (
              <button type="button" onClick={handleReset} className="rounded-lg px-3.5 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10">
                Reset to default
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3.5 py-2 text-sm font-medium text-gray-400 transition-colors hover:bg-white/5 hover:text-gray-200">
              Cancel
            </button>
            <button type="submit" className="rounded-lg bg-white px-3.5 py-2 text-sm font-medium text-gray-950 transition-colors hover:bg-gray-100">
              Save
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
