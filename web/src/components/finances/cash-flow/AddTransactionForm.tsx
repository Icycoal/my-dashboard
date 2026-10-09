import { useState, useEffect } from 'react';
import { useFinanceStore } from '@/lib/financeStore';
import { generateId, MONTH_NAMES } from '@/lib/finances/formatters';
import type { RecurrenceType, Transaction } from '@/lib/finances-types';
import Modal from '@/components/finances/common/Modal';

interface TransactionDefaults {
  category?: string;
  description?: string;
  amount?: number;
  isExpense?: boolean;
  month?: number;
  day?: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  defaultMonth?: number;
  defaultDay?: number;
  defaults?: TransactionDefaults;
  /** When set, the form edits this existing transaction instead of creating a new one. */
  editTransaction?: Transaction;
}

const inputClass = 'mt-1.5 w-full rounded-lg border border-white/[0.08] bg-gray-950/60 px-3.5 py-2 text-sm text-gray-100 placeholder:text-gray-600 transition-colors focus:border-white/20 focus:outline-none focus:ring-2 focus:ring-white/5';
const labelClass = 'block text-xs font-medium uppercase tracking-[0.06em] text-gray-500';

function fieldsFrom(defaults: TransactionDefaults | undefined, defaultMonth: number | undefined, defaultDay: number | undefined, editTransaction: Transaction | undefined) {
  if (editTransaction) {
    return {
      category: editTransaction.category,
      amount: Math.abs(editTransaction.amount).toString(),
      isExpense: editTransaction.amount < 0,
      month: editTransaction.month.toString(),
      day: editTransaction.day.toString(),
      description: editTransaction.description,
      recurrence: editTransaction.recurrence ?? 'once',
      endDate: editTransaction.endDate ?? '',
    };
  }
  return {
    category: defaults?.category ?? '',
    amount: defaults?.amount?.toString() ?? '',
    isExpense: defaults?.isExpense ?? true,
    month: (defaults?.month ?? defaultMonth ?? new Date().getMonth() + 1).toString(),
    day: (defaults?.day ?? defaultDay)?.toString() ?? '',
    description: defaults?.description ?? '',
    recurrence: 'once' as RecurrenceType,
    endDate: '',
  };
}

export default function AddTransactionForm({ open, onClose, defaultMonth, defaultDay, defaults, editTransaction }: Props) {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const activeYear = useFinanceStore((s) => s.activeYear);
  const isEditing = !!editTransaction;
  const initial = fieldsFrom(defaults, defaultMonth, defaultDay, editTransaction);

  const [category, setCategory] = useState(initial.category);
  const [amount, setAmount] = useState(initial.amount);
  const [isExpense, setIsExpense] = useState(initial.isExpense);
  const [month, setMonth] = useState(initial.month);
  const [day, setDay] = useState(initial.day);
  const [description, setDescription] = useState(initial.description);
  const [recurrence, setRecurrence] = useState<RecurrenceType>(initial.recurrence);
  const [endDate, setEndDate] = useState(initial.endDate);

  useEffect(() => {
    if (open) {
      const f = fieldsFrom(defaults, defaultMonth, defaultDay, editTransaction);
      setCategory(f.category);
      setAmount(f.amount);
      setIsExpense(f.isExpense);
      setMonth(f.month);
      setDay(f.day);
      setDescription(f.description);
      setRecurrence(f.recurrence);
      setEndDate(f.endDate);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editTransaction]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!amount || !month || !day) return;
    const parsedAmount = parseFloat(amount);
    dispatch({
      type: isEditing ? 'UPDATE_TRANSACTION' : 'ADD_TRANSACTION',
      transaction: {
        id: editTransaction?.id ?? generateId(),
        category: category || (isExpense ? 'Expense' : 'Income'),
        amount: isExpense ? -parsedAmount : parsedAmount,
        year: editTransaction?.year ?? activeYear,
        month: parseInt(month),
        day: parseInt(day),
        description: description || category || (isExpense ? 'Expense' : 'Income'),
        recurrence,
        endDate: recurrence !== 'once' && endDate ? endDate : undefined,
        plaidTransactionId: editTransaction?.plaidTransactionId,
        plaidAccountId: editTransaction?.plaidAccountId,
      },
    });
    setCategory('');
    setAmount('');
    setDescription('');
    setDay('');
    setRecurrence('once');
    setEndDate('');
    onClose();
  }

  function handleDelete() {
    if (!editTransaction) return;
    dispatch({ type: 'DELETE_TRANSACTION', id: editTransaction.id });
    onClose();
  }

  const recurrenceOptions: { value: RecurrenceType; label: string }[] = [
    { value: 'once', label: 'One-time' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'monthly', label: 'Monthly' },
    { value: 'annually', label: 'Annually' },
  ];

  const segClass = (active: boolean) =>
    `flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
      active ? 'bg-white/[0.08] text-gray-50' : 'text-gray-500 hover:text-gray-200'
    }`;

  return (
    <Modal open={open} onClose={onClose} title={isEditing ? 'Edit Transaction' : 'Add Transaction'}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex gap-1 rounded-lg border border-white/[0.06] bg-gray-950/60 p-1">
          <button
            type="button"
            onClick={() => setIsExpense(true)}
            className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
              isExpense ? 'bg-white/[0.08] text-gray-50' : 'text-gray-500 hover:text-gray-200'
            }`}
          >
            Expense
          </button>
          <button
            type="button"
            onClick={() => setIsExpense(false)}
            className={`flex-1 rounded-md py-1.5 text-sm font-medium transition-colors ${
              !isExpense ? 'bg-white/[0.08] text-gray-50' : 'text-gray-500 hover:text-gray-200'
            }`}
          >
            Income
          </button>
        </div>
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
          <input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className={inputClass} required autoFocus />
        </div>
        <div>
          <label className={labelClass}>Recurrence</label>
          <div className="mt-1.5 flex gap-1 rounded-lg border border-white/[0.06] bg-gray-950/60 p-1">
            {recurrenceOptions.map(opt => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRecurrence(opt.value)}
                className={segClass(recurrence === opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {recurrence !== 'once' && (
            <>
              <p className="mt-2 text-xs text-gray-500">
                {recurrence === 'weekly' && `Repeats every week starting ${MONTH_NAMES[parseInt(month) - 1]} ${day}`}
                {recurrence === 'monthly' && `Repeats on the ${day}th of every month`}
                {recurrence === 'annually' && `Repeats every ${MONTH_NAMES[parseInt(month) - 1]} ${day}`}
              </p>
              <div className="mt-2">
                <label className={labelClass}>End Date (optional)</label>
                <input
                  type="date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className={inputClass}
                  placeholder="No end date"
                />
              </div>
            </>
          )}
        </div>
        <div>
          <label className={labelClass}>Category</label>
          <input type="text" value={category} onChange={e => setCategory(e.target.value)} placeholder="e.g. Rent, Groceries, Subscription" className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>Description (optional)</label>
          <input type="text" value={description} onChange={e => setDescription(e.target.value)} className={inputClass} />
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
              {isEditing ? 'Save' : 'Add'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
