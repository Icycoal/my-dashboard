import { useState, useEffect } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { generateId, MONTH_NAMES } from '@/lib/finances/formatters';
import type { Paycheck } from '@/lib/finances-types';
import Modal from '@/components/finances/common/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
  defaultMonth?: number;
  defaultDay?: number;
  /** When set, the form edits this existing paycheck instead of creating a new one. */
  editPaycheck?: Paycheck;
}

const inputClass = 'mt-1.5 w-full rounded-lg border border-white/[0.08] bg-gray-950/60 px-3.5 py-2 text-sm text-gray-100 placeholder:text-gray-600 transition-colors focus:border-white/20 focus:outline-none focus:ring-2 focus:ring-white/5';
const labelClass = 'block text-xs font-medium uppercase tracking-[0.06em] text-gray-500';

export default function AddPaycheckForm({ open, onClose, defaultMonth, defaultDay, editPaycheck }: Props) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const activeYear = useFinanceStore((s) => s.activeYear);
  const isEditing = !!editPaycheck;
  const [month, setMonth] = useState((editPaycheck?.month ?? defaultMonth ?? new Date().getMonth() + 1).toString());
  const [day, setDay] = useState((editPaycheck?.day ?? defaultDay)?.toString() ?? '');
  const [amount, setAmount] = useState(editPaycheck?.amount?.toString() ?? '');

  useEffect(() => {
    if (open) {
      setMonth((editPaycheck?.month ?? defaultMonth ?? new Date().getMonth() + 1).toString());
      setDay((editPaycheck?.day ?? defaultDay)?.toString() ?? '');
      setAmount(editPaycheck?.amount?.toString() ?? '');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editPaycheck]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!month || !day || !amount) return;
    dispatch({
      type: isEditing ? 'UPDATE_PAYCHECK' : 'ADD_PAYCHECK',
      paycheck: {
        id: editPaycheck?.id ?? generateId(),
        year: editPaycheck?.year ?? activeYear,
        month: parseInt(month),
        day: parseInt(day),
        amount: parseFloat(amount),
      },
    });
    setDay('');
    onClose();
  }

  function handleDelete() {
    if (!editPaycheck) return;
    dispatch({ type: 'DELETE_PAYCHECK', id: editPaycheck.id });
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title={isEditing ? 'Edit Paycheck' : 'Add Paycheck'}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>Month</label>
            <select value={month} onChange={e => setMonth(e.target.value)} className={inputClass}>
              {MONTH_NAMES.map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>Day</label>
            <input type="number" min="1" max="31" value={day} onChange={e => setDay(e.target.value)} className={inputClass} required />
          </div>
        </div>
        <div>
          <label className={labelClass}>Amount</label>
          <input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="2712.10" className={inputClass} required />
        </div>
        <div className="flex items-center justify-between pt-2">
          {isEditing ? (
            <button type="button" onClick={handleDelete} className="rounded-lg px-3.5 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10">
              Delete
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-3.5 py-2 text-sm font-medium text-gray-400 transition-colors hover:bg-white/5 hover:text-gray-200">
              Cancel
            </button>
            <button type="submit" className="rounded-lg bg-white px-3.5 py-2 text-sm font-medium text-gray-950 transition-colors hover:bg-gray-100">
              {isEditing ? 'Save' : 'Add Paycheck'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
