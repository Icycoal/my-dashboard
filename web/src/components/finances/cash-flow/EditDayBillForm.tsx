import { useState, useEffect } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { MONTH_NAMES } from '@/lib/finances/formatters';
import Modal from '@/components/finances/common/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
  year: number;
  month: number;
  cardId: string;
  cardName: string;
  billedAmount: number;
  spentAmount: number;
  hasBill: boolean;
}

const inputClass = 'mt-1.5 w-full rounded-lg border border-white/[0.08] bg-gray-950/60 px-3.5 py-2 text-sm text-gray-100 placeholder:text-gray-600 transition-colors focus:border-white/20 focus:outline-none focus:ring-2 focus:ring-white/5';
const labelClass = 'block text-xs font-medium uppercase tracking-[0.06em] text-gray-500';

export default function EditDayBillForm({ open, onClose, year, month, cardId, cardName, billedAmount, spentAmount, hasBill }: Props) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const [billedInput, setBilledInput] = useState(billedAmount.toString());
  const [spentInput, setSpentInput] = useState(spentAmount.toString());

  useEffect(() => {
    if (open) {
      setBilledInput(billedAmount.toString());
      setSpentInput(spentAmount.toString());
    }
  }, [open, billedAmount, spentAmount]);

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    dispatch({
      type: 'SET_BILL',
      bill: {
        cardId,
        year,
        month,
        billedAmount: parseFloat(billedInput) || 0,
        spentAmount: parseFloat(spentInput) || 0,
      },
    });
    onClose();
  }

  function handleDelete() {
    dispatch({ type: 'DELETE_BILL', cardId, year, month });
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title={`Edit ${cardName} · ${MONTH_NAMES[month - 1]}`}>
      <form onSubmit={handleSave} className="space-y-4">
        <div>
          <label className={labelClass}>Billed Amount</label>
          <input
            type="number"
            step="0.01"
            value={billedInput}
            onChange={e => setBilledInput(e.target.value)}
            className={inputClass}
            autoFocus
          />
        </div>
        <div>
          <label className={labelClass}>Spent (current cycle)</label>
          <input
            type="number"
            step="0.01"
            value={spentInput}
            onChange={e => setSpentInput(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex items-center justify-between pt-2">
          {hasBill ? (
            <button type="button" onClick={handleDelete} className="rounded-lg px-3.5 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10">
              Delete
            </button>
          ) : <span />}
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
