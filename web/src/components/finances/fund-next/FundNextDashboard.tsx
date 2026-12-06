'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useShallow } from 'zustand/react/shallow';
import { useFinanceStore } from '@/lib/financeStore';
import { financeSettings } from '@/lib/clientSettings';
import { formatCurrency } from '@/lib/finances/formatters';
import { calculateYearlySchedule } from '@/lib/finances/calculations';
import { getManualTrad401kPerCheck, getEffectiveHourlyRate } from '@/lib/finances/tax';
import { BIWEEKLY_DAYS_PER_CHECK } from '@/lib/finances/constants';
import {
  getContributionLimit,
  getContributionsTotal,
  getHsaEmployerContribution,
} from '@/lib/finances/contributions';
import { buildFundNextSteps, estimateMonthlyExpenses, type FundStep, type StepStatus } from '@/lib/finances/fundNext';
import { card, input, pageTitle, pageSubtitle, sectionLabel } from '@/lib/ui';

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Limit lookups can throw while settings (e.g. birthday for HSA) aren't set yet. */
function safeLimit(fn: () => number): number {
  try {
    return fn();
  } catch {
    return 0;
  }
}

const STATUS_STYLE: Record<StepStatus, { label: string; pill: string; dot: string }> = {
  done:    { label: 'Done',      pill: 'bg-emerald-500/10 text-emerald-400', dot: 'bg-emerald-400' },
  next:    { label: 'Next step', pill: 'bg-blue-500/15 text-blue-300',       dot: 'bg-blue-400' },
  todo:    { label: 'Later',     pill: 'bg-white/[0.05] text-gray-400',      dot: 'bg-gray-500' },
  waiting: { label: 'Not yet',   pill: 'bg-amber-500/10 text-amber-400',     dot: 'bg-amber-400' },
  skipped: { label: 'N/A',       pill: 'bg-white/[0.03] text-gray-500',      dot: 'bg-gray-700' },
};

function NumberSetting({
  label, value, onCommit, suffix, placeholder, step = 1,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  suffix?: string;
  placeholder?: string;
  step?: number;
}) {
  // Keep a local string so typing a partial number isn't clobbered by re-renders.
  const [raw, setRaw] = useState(value ? String(value) : '');
  useEffect(() => setRaw(value ? String(value) : ''), [value]);
  return (
    <label className="block">
      <span className={sectionLabel}>{label}</span>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          type="number"
          min={0}
          step={step}
          inputMode="decimal"
          value={raw}
          placeholder={placeholder}
          onChange={(e) => setRaw(e.target.value)}
          onBlur={() => {
            const n = parseFloat(raw);
            onCommit(Number.isFinite(n) && n >= 0 ? n : 0);
          }}
          className={`${input} w-full tabular-nums`}
        />
        {suffix && <span className="text-xs text-gray-500">{suffix}</span>}
      </div>
    </label>
  );
}

function StepRow({ step, index }: { step: FundStep; index: number }) {
  const style = STATUS_STYLE[step.status];
  const dim = step.status === 'done' || step.status === 'skipped';
  return (
    <li className={`flex gap-4 px-5 py-4 ${step.status === 'next' ? 'bg-blue-500/[0.04]' : ''}`}>
      <div className="flex flex-col items-center pt-0.5">
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${
            step.status === 'done' ? 'bg-emerald-500/15 text-emerald-400' : step.status === 'next' ? 'bg-blue-500/20 text-blue-200' : 'bg-white/[0.05] text-gray-400'
          }`}
        >
          {step.status === 'done' ? '✓' : index + 1}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={`text-sm font-medium ${dim ? 'text-gray-400' : 'text-gray-100'}`}>{step.title}</h3>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${style.pill}`}>{style.label}</span>
        </div>
        <p className={`mt-1 text-sm ${dim ? 'text-gray-500' : 'text-gray-300'}`}>{step.detail}</p>
        {step.progress != null && (
          <div className="mt-2 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-white/[0.06]">
            <div className={`h-full rounded-full ${style.dot}`} style={{ width: `${Math.round(step.progress * 100)}%` }} />
          </div>
        )}
        <p className="mt-2 text-xs text-gray-500">
          <span className="font-medium text-gray-400">Why here: </span>
          {step.why}
        </p>
      </div>
      {step.href && step.status !== 'done' && step.status !== 'skipped' && (
        <Link href={step.href} className="shrink-0 self-start text-xs font-medium text-blue-400 hover:text-blue-300">
          Open →
        </Link>
      )}
    </li>
  );
}

export default function FundNextDashboard() {
  const dispatch = useFinanceStore((s) => s.dispatch);
  const sv = useFinanceStore((s) => s.settingsVersion);
  const state = useFinanceStore(useShallow((s) => ({
    currentBalance: s.currentBalance,
    creditCards: s.creditCards,
    recurringPayments: s.recurringPayments,
    transactions: s.transactions,
    spendBudgetOverride: s.spendBudgetOverride,
    debts: s.debts,
    payConfig: s.payConfig,
    holidays: s.holidays,
    contributionLimits: s.contributionLimits,
    contributions: s.contributions,
    fundNext: s.fundNext,
  })));

  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const settings = state.fundNext;

  const estimatedExpenses = useMemo(() => estimateMonthlyExpenses(state, todayISO()), [state]);
  const monthlyExpenses = settings.monthlyExpensesOverride > 0 ? settings.monthlyExpensesOverride : estimatedExpenses;

  const steps = useMemo(() => {
    const fs = financeSettings();
    const { payConfig } = state;
    const hasPay = payConfig.hourlyRate > 0 || (payConfig.fixedMonthlyGross ?? 0) > 0;

    let schedule = null;
    if (hasPay) {
      try {
        schedule = calculateYearlySchedule(state, year, year)[year] ?? null;
      } catch {
        schedule = null; // settings (e.g. birthday) not configured yet
      }
    }

    // Effective employee 401k rate. Biweekly pay uses the % setting (or a manual
    // per-check amount); monthly pay uses fixed $ amounts, so derive the % from the plan.
    let employee401kPct = payConfig.employeeContrib401kPct ?? fs.defaultEmployee401kPct;
    const manualPerCheck = getManualTrad401kPerCheck(payConfig, year);
    if (!payConfig.biweeklyStartDate) {
      employee401kPct = schedule && schedule.grossPay > 0
        ? Math.round(((schedule.trad401k + schedule.roth401k) / schedule.grossPay) * 1000) / 10
        : 0;
    } else if (manualPerCheck != null) {
      const grossPerCheck = getEffectiveHourlyRate(payConfig, year, 7) * payConfig.hoursPerDay * BIWEEKLY_DAYS_PER_CHECK;
      if (grossPerCheck > 0) employee401kPct = Math.round((manualPerCheck / grossPerCheck) * 1000) / 10;
    }

    return buildFundNextSteps({
      year,
      cash: state.currentBalance,
      monthlyExpenses,
      starterMonths: settings.starterMonths,
      emergencyMonths: settings.emergencyMonths,
      debts: state.debts ?? [],
      schedule,
      employee401kPct,
      employerMatchPct: payConfig.employerMatchPct ?? fs.defaultEmployerMatchPct,
      matchStartYear: fs.contrib401kStartYear,
      limits: {
        k401: safeLimit(() => getContributionLimit(state, '401k', year)),
        hsa: safeLimit(() => getContributionLimit(state, 'HSA', year)),
        rothIra: safeLimit(() => getContributionLimit(state, 'Roth IRA', year)),
      },
      logged: {
        k401: getContributionsTotal(state, '401k', year),
        hsa: getContributionsTotal(state, 'HSA', year),
        rothIra: getContributionsTotal(state, 'Roth IRA', year),
      },
      hsaEmployer: safeLimit(() => getHsaEmployerContribution(state, year)),
    });
    // sv: settings singleton changes (limits, birthday) should recompute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, year, monthlyExpenses, settings, sv]);

  const next = steps.find((s) => s.status === 'next');
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const activeCount = steps.filter((s) => s.status !== 'skipped').length;

  return (
    <div className="mx-auto max-w-4xl space-y-8 px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className={pageTitle}>What to fund next</h1>
          <p className={pageSubtitle}>
            A common order for where each new dollar goes, checked against your own numbers.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-white/[0.06] bg-gray-900/60 p-1">
          {[currentYear, currentYear + 1].map((y) => (
            <button
              key={y}
              onClick={() => setYear(y)}
              className={`rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors ${
                year === y ? 'bg-white/[0.08] text-gray-50' : 'text-gray-500 hover:text-gray-200'
              }`}
            >
              {y}
            </button>
          ))}
        </div>
      </div>

      <div className={`${card} p-6`}>
        <p className={sectionLabel}>Your next step · {doneCount} of {activeCount} done</p>
        {next ? (
          <>
            <p className="mt-2 text-xl font-semibold tracking-tight text-gray-50">{next.title}</p>
            <p className="mt-1 text-sm text-gray-300">{next.detail}</p>
          </>
        ) : (
          <p className="mt-2 text-xl font-semibold tracking-tight text-gray-50">Every step is covered for {year}.</p>
        )}
      </div>

      <div className={`${card} grid grid-cols-1 gap-4 p-5 sm:grid-cols-3`}>
        <div>
          <NumberSetting
            label="Monthly expenses"
            value={settings.monthlyExpensesOverride}
            placeholder={estimatedExpenses > 0 ? estimatedExpenses.toFixed(0) : '0'}
            onCommit={(v) => dispatch({ type: 'SET_FUND_NEXT', settings: { monthlyExpensesOverride: v } })}
            suffix="$/mo"
          />
          <p className="mt-1 text-[11px] text-gray-500">
            {settings.monthlyExpensesOverride > 0
              ? `Using your number. Estimate: ${formatCurrency(estimatedExpenses)}. Clear to use it.`
              : `Estimated from card budgets and recurring costs. Type a number to override.`}
          </p>
        </div>
        <NumberSetting
          label="Starter fund"
          value={settings.starterMonths}
          step={0.5}
          onCommit={(v) => dispatch({ type: 'SET_FUND_NEXT', settings: { starterMonths: v || 1 } })}
          suffix="months"
        />
        <NumberSetting
          label="Full emergency fund"
          value={settings.emergencyMonths}
          step={0.5}
          onCommit={(v) => dispatch({ type: 'SET_FUND_NEXT', settings: { emergencyMonths: v || 6 } })}
          suffix="months"
        />
      </div>

      <ol className={`${card} divide-y divide-white/[0.05] overflow-hidden`}>
        {steps.map((s, i) => <StepRow key={s.id} step={s} index={i} />)}
      </ol>

      <p className="text-xs leading-relaxed text-gray-500">
        This is a general rule of thumb for learning, not personalized financial advice. Your job stability,
        income, plan fees, fund choices, and goals (like buying a home soon) can reasonably change the order.
        Contribution limits come from Admin Settings; double-check them against the IRS figures for {year}.
      </p>
    </div>
  );
}
