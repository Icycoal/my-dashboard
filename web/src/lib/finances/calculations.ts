import type { FinanceState, Transaction, YearlyPaySchedule, DayOverride } from '@/lib/finances-types';
import { getDaysInMonth } from './formatters';
import { getMonthlyNetPay, getBiweeklyDatesInMonth, getContribFromMonth, calculateBiweeklyPaycheckNet, calculateMonthlyPaycheck, calculateBiweeklyBreakdown, getEffectiveHourlyRate, getManualTrad401kPerCheck, calculateAnnualFederalTax, getStandardDeduction, type AnnualTaxSummary } from './tax';
import { getContributionLimit, getContributionsTotal, getHsaEmployerContribution } from './contributions';
import { getMortgageInfo, getMonthlyOwnershipCosts, isOwnedMonth, isOnOrAfterPurchase, isMortgageActiveMonth, isRentCategory } from './realEstate';
import { BIWEEKLY_CHECKS_PER_YEAR, BIWEEKLY_DAYS_PER_CHECK } from './constants';
import { financeSettings } from '@/lib/clientSettings';

/**
 * Single source of truth for per-check 401k and HSA amounts. Used by PaySection, cash flow, and projection.
 * `annual401k`/`annualHsa` are the true full-year totals — already-logged lump-sum
 * contributions (e.g. maxed out early, outside payroll) plus whatever's left to
 * withhold from remaining paychecks. perCheck drops to 0 once a limit is already met,
 * but the annual total still reflects the money that was actually invested this year.
 */
export function getBiweeklyContribAmounts(
  state: Pick<FinanceState, 'payConfig' | 'contributionLimits' | 'contributions'>,
  year: number,
): { perCheck401k: number; perCheckHsa: number; numChecks: number; annual401k: number; annualHsa: number } {
  const { payConfig } = state;
  if (!payConfig.biweeklyStartDate) return { perCheck401k: 0, perCheckHsa: 0, numChecks: 0, annual401k: 0, annualHsa: 0 };

  const biweeklyStart = new Date(payConfig.biweeklyStartDate + 'T12:00:00');
  const biweeklyStartYear = biweeklyStart.getFullYear();
  const fromMonth = getContribFromMonth(payConfig, year);
  let numChecks = 0;
  for (let m = fromMonth; m <= 12; m++) {
    numChecks += getBiweeklyDatesInMonth(payConfig.biweeklyStartDate, year, m).length;
  }

  // The very first check may be partial (started mid-pay-period). Count it
  // fractionally so per-check amounts spread across the real paid days and the
  // annual targets still land exactly.
  const firstCheckFraction = Math.min(1, Math.max(0,
    (payConfig.firstCheckWorkDays ?? BIWEEKLY_DAYS_PER_CHECK) / BIWEEKLY_DAYS_PER_CHECK));
  if (year === biweeklyStartYear && biweeklyStart.getMonth() + 1 >= fromMonth && firstCheckFraction < 1) {
    numChecks -= 1 - firstCheckFraction;
  }

  const limit401k = getContributionLimit(state, '401k', year);
  const limitHsa   = getContributionLimit(state, 'HSA',  year);
  const contributed401k = getContributionsTotal(state, '401k', year);
  const contributedHsa  = getContributionsTotal(state, 'HSA',  year);

  const { defaultEmployee401kPct } = financeSettings();
  // Employee eligibility runs off contrib401kFromMonth (already applied via `fromMonth`
  // above), independent of the employer-match waiting period. An explicit per-year
  // contributionLimits override (e.g. a manually chosen catch-up target) is used
  // directly as the target rather than being capped by the standing %-of-gross rate.
  const contribPct  = (payConfig.employeeContrib401kPct ?? defaultEmployee401kPct) / 100;
  // Mirrors calculateYearlySchedule's "second half" convention: with a mid-year raise (via
  // salaryByYear or annualRaisePct), rate from July on is the representative rate for a
  // target spread evenly across the remaining checks, since almost every year's remaining
  // checks extend into H2.
  const effectiveRate = getEffectiveHourlyRate(payConfig, year, 7);
  const grossPerCheck = effectiveRate * payConfig.hoursPerDay * BIWEEKLY_DAYS_PER_CHECK;
  const hasExplicit401kLimit = state.contributionLimits?.[`${year}-401k`] != null;
  const target401k  = hasExplicit401kLimit
    ? limit401k
    : Math.min(limit401k, contribPct * grossPerCheck * BIWEEKLY_CHECKS_PER_YEAR);
  const remaining401k = Math.max(0, target401k - contributed401k);
  const manualPerCheck401k = getManualTrad401kPerCheck(payConfig, year);
  const perCheck401k = manualPerCheck401k != null
    ? manualPerCheck401k
    : (numChecks > 0 ? Math.round(remaining401k / numChecks * 100) / 100 : 0);

  // Employer HSA deposits count toward the IRS limit, so payroll withholding only
  // needs to cover what's left after them (and any already-logged contributions).
  const remainingHsa = Math.max(0, limitHsa - getHsaEmployerContribution(state, year) - contributedHsa);
  const perCheckHsa  = numChecks > 0 ? Math.round(remainingHsa / numChecks * 100) / 100 : 0;

  const annual401k = Math.round((contributed401k + perCheck401k * numChecks) * 100) / 100;
  const annualHsa  = Math.round((contributedHsa  + perCheckHsa  * numChecks) * 100) / 100;

  return { perCheck401k, perCheckHsa, numChecks, annual401k, annualHsa };
}

export function getMonthlyTotal(state: Pick<FinanceState, 'creditCards' | 'monthlyBills' | 'recurringPayments'>, year: number, month: number): number {
  const billsTotal = state.creditCards.reduce((sum, card) => {
    const bill = state.monthlyBills.find(
      b => b.cardId === card.id && b.year === year && b.month === month
    );
    // Totals reflect actual billed amounts only. monthlyBudget is a spending
    // cap (used for the budget bar), not a stand-in for an amount due.
    if (bill && bill.billedAmount > 0) return sum + bill.billedAmount;
    return sum;
  }, 0);

  const recurringTotal = state.recurringPayments
    .reduce((sum, r) => sum + r.amount, 0);

  return billsTotal + recurringTotal;
}

export function getCardMonthlyBill(state: Pick<FinanceState, 'monthlyBills'>, cardId: string, year: number, month: number) {
  return state.monthlyBills.find(
    b => b.cardId === cardId && b.year === year && b.month === month
  );
}

export function getMonthlySpentTotal(state: Pick<FinanceState, 'monthlyBills'>, year: number, month: number): number {
  return state.monthlyBills
    .filter(b => b.year === year && b.month === month)
    .reduce((sum, b) => sum + b.spentAmount, 0);
}

export interface CardBudgetLine {
  id: string;
  name: string;
  /** Day-to-day portion: card.monthlyBudget − card.travelBudget. */
  budget: number;
  spent: number;
  remaining: number;
  travelBudget: number;
  travelSpent: number;
  travelRemaining: number;
}

export interface DailyBudgetSummary {
  year: number;
  month: number;
  /** Where the target month sits relative to today. */
  status: 'past' | 'current' | 'future';
  /** Day-to-day budget actually used: the manual override when set, otherwise the sum of each card's (monthlyBudget − travelBudget). */
  totalBudget: number;
  /** Sum of per-card day-to-day budgets, regardless of override (shown for reference). */
  cardBudgetTotal: number;
  /** The manual override amount when set, else null. */
  override: number | null;
  spent: number;
  /** Sum of this month's card spend tagged `isTravel` — excluded from `spent`/`remaining`/`perDay`/`perWeek` so a trip doesn't distort the everyday allowance. */
  travelSpent: number;
  /** Sum of per-card travelBudget. */
  travelBudgetTotal: number;
  /** travelBudgetTotal − travelSpent. */
  travelRemaining: number;
  remaining: number;
  daysInMonth: number;
  /** Days already elapsed in the month (full month if past, today's date if current, 0 if future). */
  daysElapsed: number;
  /** Average spent per elapsed day so far (0 before any day elapsed). */
  avgPerDaySpent: number;
  /** Days remaining in the month, including today (0 for past months). */
  daysLeft: number;
  /** Calendar weeks remaining (today's partial week counts as one). */
  weeksLeft: number;
  /** Remaining budget evenly split across the days left. */
  perDay: number;
  /** Remaining budget evenly split across the weeks left. */
  perWeek: number;
  perCard: CardBudgetLine[];
}

/**
 * "What can I still spend this month" tracker for any month. Budget = sum of
 * each card's day-to-day budget — monthlyBudget minus whatever's carved out as
 * travelBudget (or the manual override, which stands in for the whole day-to-day
 * total). Spent ignores statement cycles entirely: it sums card transactions
 * dated within the calendar month, mapped to cards by Plaid account, and splits
 * out anything tagged `isTravel` into its own travel bucket so a trip doesn't
 * distort the everyday allowance. For the current month the day-to-day remainder
 * is sliced into a per-day / per-week allowance for the days left; past months
 * are fully elapsed (0 days left) and future months have the whole month
 * remaining. `target` defaults to the month containing `now`; `now` is
 * injectable for testing.
 */
export function getDailyBudgetSummary(
  state: Pick<FinanceState, 'creditCards' | 'transactions' | 'spendBudgetOverride'>,
  target?: { year: number; month: number },
  now: Date = new Date(),
): DailyBudgetSummary {
  const year = target?.year ?? now.getFullYear();
  const month = target?.month ?? now.getMonth() + 1;
  const daysInMonth = getDaysInMonth(year, month);

  const nowYear = now.getFullYear();
  const nowMonth = now.getMonth() + 1;
  const status: DailyBudgetSummary['status'] =
    year < nowYear || (year === nowYear && month < nowMonth) ? 'past'
    : year === nowYear && month === nowMonth ? 'current'
    : 'future';

  // Days elapsed / left depend on where the month sits relative to today.
  const daysElapsed = status === 'past' ? daysInMonth : status === 'current' ? now.getDate() : 0;
  const daysLeft = status === 'past' ? 0 : daysInMonth - daysElapsed + (status === 'current' ? 1 : 0);
  const weeksLeft = Math.max(1, Math.ceil(daysLeft / 7));

  // Map Plaid account -> card so transactions can be attributed to a card.
  const acctToCard = new Map<string, string>();
  state.creditCards.forEach(c => { if (c.plaidAccountId) acctToCard.set(c.plaidAccountId, c.id); });

  // Calendar-month spend per card: expense transactions dated this month, on a
  // card account. Statement cycles don't matter — only the transaction date.
  // Transactions tagged `isTravel` are tallied into their own per-card bucket
  // and left out of spentByCard so they don't eat into the everyday allowance.
  const spentByCard = new Map<string, number>();
  const travelSpentByCard = new Map<string, number>();
  for (const tx of state.transactions) {
    if (tx.category === 'Transfer' || tx.amount >= 0) continue;
    if (tx.year !== year || tx.month !== month) continue;
    const cardId = tx.plaidAccountId ? acctToCard.get(tx.plaidAccountId) : undefined;
    if (!cardId) continue;
    if (tx.isTravel) {
      travelSpentByCard.set(cardId, (travelSpentByCard.get(cardId) ?? 0) + Math.abs(tx.amount));
      continue;
    }
    spentByCard.set(cardId, (spentByCard.get(cardId) ?? 0) + Math.abs(tx.amount));
  }

  const perCard: CardBudgetLine[] = state.creditCards.map(card => {
    const totalCardBudget = card.monthlyBudget && card.monthlyBudget > 0 ? card.monthlyBudget : 0;
    const travelBudget = card.travelBudget && card.travelBudget > 0 ? card.travelBudget : 0;
    const budget = Math.max(0, totalCardBudget - travelBudget);
    const spent = spentByCard.get(card.id) ?? 0;
    const travelSpent = travelSpentByCard.get(card.id) ?? 0;
    return {
      id: card.id,
      name: card.name,
      budget,
      spent,
      remaining: budget - spent,
      travelBudget,
      travelSpent,
      travelRemaining: travelBudget - travelSpent,
    };
  });

  const cardBudgetTotal = perCard.reduce((s, c) => s + c.budget, 0);
  const override = state.spendBudgetOverride && state.spendBudgetOverride > 0 ? state.spendBudgetOverride : null;
  const totalBudget = override ?? cardBudgetTotal;
  const spent = perCard.reduce((s, c) => s + c.spent, 0);
  const remaining = totalBudget - spent;
  const travelBudgetTotal = perCard.reduce((s, c) => s + c.travelBudget, 0);
  const travelSpent = perCard.reduce((s, c) => s + c.travelSpent, 0);

  return {
    year,
    month,
    status,
    totalBudget,
    cardBudgetTotal,
    override,
    spent,
    travelSpent: Math.round(travelSpent * 100) / 100,
    travelBudgetTotal,
    travelRemaining: Math.round((travelBudgetTotal - travelSpent) * 100) / 100,
    remaining,
    daysInMonth,
    daysElapsed,
    avgPerDaySpent: daysElapsed > 0 ? spent / daysElapsed : 0,
    daysLeft,
    weeksLeft,
    perDay: daysLeft > 0 ? remaining / daysLeft : 0,
    perWeek: daysLeft > 0 ? remaining / weeksLeft : 0,
    perCard,
  };
}

export interface CalendarEvent {
  label: string;
  amount: number;
  // Exactly one of these (or neither, for events with no per-day edit path) identifies
  // how the cash-flow calendar's day-detail view can edit/delete this occurrence:
  txId?: string;         // a real Transaction record — edit/delete it directly
  paycheckId?: string;   // a manual Paycheck record — edit/delete via UPDATE_PAYCHECK/DELETE_PAYCHECK
  ccCardId?: string;     // a credit card bill — edit/delete via SET_BILL/DELETE_BILL for this cardId+year+month
  sourceKey?: string;    // a formula-driven event (paycheck/recurring/house/brokerage) — edit/skip via a DayOverride
  overrideId?: string;   // set when a DayOverride already exists for this sourceKey+day
  skipped?: boolean;     // true when a DayOverride skipped this occurrence (shown so it can be restored)
}

export interface DailyBalanceEntry {
  day: number;
  balance: number;
  events: CalendarEvent[];
}

/**
 * Applies a DayOverride (if any) for `sourceKey` on this day, then pushes the
 * resulting event (unless skipped or zero) and returns the signed balance delta.
 * `amount` must already be signed (positive = income, negative = expense).
 */
function applyEvent(
  events: CalendarEvent[],
  overridesForDay: DayOverride[],
  sourceKey: string,
  label: string,
  amount: number,
): number {
  const ov = overridesForDay.find(o => o.sourceKey === sourceKey);
  if (ov?.skip) {
    events.push({ label, amount: 0, sourceKey, overrideId: ov.id, skipped: true });
    return 0;
  }
  const finalAmount = ov?.amount ?? amount;
  if (finalAmount === 0) return 0;
  events.push({ label, amount: finalAmount, sourceKey, overrideId: ov?.id });
  return finalAmount;
}

/**
 * Days since 1970-01-01 for a proleptic-Gregorian (y, m, d), computed with
 * pure integer arithmetic (Howard Hinnant's days_from_civil). Used instead of
 * `new Date(...)` in the recurrence checks below, which run for every
 * (day × transaction) pair across a multi-decade simulation — Date
 * construction there was measurably the dominant cost.
 */
function daysFromCivil(y: number, m: number, d: number): number {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Sortable integer for a (year, month, day) triple — valid for ordering since month/day are always < 100. */
function dateKey(y: number, m: number, d: number): number {
  return y * 10000 + m * 100 + d;
}

/**
 * Check if a recurring transaction fires on a given date.
 */
export function doesTransactionOccur(tx: Transaction, year: number, month: number, day: number): boolean {
  const txKey = dateKey(tx.year, tx.month, tx.day);
  const checkKey = dateKey(year, month, day);

  if (checkKey < txKey) return false;

  if (tx.endDate) {
    const [ey, em, ed] = tx.endDate.split('-').map(Number);
    if (checkKey > dateKey(ey, em, ed)) return false;
  }

  switch (tx.recurrence) {
    case 'once':
      return tx.year === year && tx.month === month && tx.day === day;

    case 'weekly': {
      const diffDays = daysFromCivil(year, month, day) - daysFromCivil(tx.year, tx.month, tx.day);
      return diffDays >= 0 && diffDays % 7 === 0;
    }

    case 'monthly':
      return day === tx.day && (year > tx.year || (year === tx.year && month >= tx.month));

    case 'annually':
      return month === tx.month && day === tx.day && year >= tx.year;

    default:
      return false;
  }
}

/**
 * All days in [1, daysInMonth] this transaction fires on, computed directly
 * (O(1) for once/monthly/annually, O(occurrences) for weekly) instead of by
 * calling `doesTransactionOccur` once per day. Same semantics as that
 * function, just batched per month so `calculateDailyBalances` doesn't have
 * to rescan every transaction on every single day.
 */
function occurrenceDaysInMonth(tx: Transaction, year: number, month: number, daysInMonth: number): number[] {
  const monthStartKey = dateKey(year, month, 1);
  const monthEndKey = dateKey(year, month, daysInMonth);
  const txKey = dateKey(tx.year, tx.month, tx.day);
  if (txKey > monthEndKey) return [];

  let endKey = Infinity;
  if (tx.endDate) {
    const [ey, em, ed] = tx.endDate.split('-').map(Number);
    endKey = dateKey(ey, em, ed);
    if (endKey < monthStartKey) return [];
  }
  const inRange = (d: number) => {
    const key = dateKey(year, month, d);
    return key >= txKey && key <= endKey;
  };

  switch (tx.recurrence) {
    case 'once':
      return tx.year === year && tx.month === month ? [tx.day] : [];

    case 'monthly': {
      if (!(year > tx.year || (year === tx.year && month >= tx.month))) return [];
      return tx.day <= daysInMonth && inRange(tx.day) ? [tx.day] : [];
    }

    case 'annually':
      return month === tx.month && year >= tx.year && tx.day <= daysInMonth && inRange(tx.day) ? [tx.day] : [];

    case 'weekly': {
      const monthStartEpoch = daysFromCivil(year, month, 1);
      const txEpoch = daysFromCivil(tx.year, tx.month, tx.day);
      let nd = (monthStartEpoch - txEpoch) % 7;
      if (nd < 0) nd += 7;
      const firstDay = nd === 0 ? 1 : 8 - nd;
      const days: number[] = [];
      for (let d = firstDay; d <= daysInMonth; d += 7) {
        if (inRange(d)) days.push(d);
      }
      return days;
    }

    default:
      return [];
  }
}

/**
 * Calculate daily balances for a month, starting from a given balance.
 * Accounts for: auto paycheck, credit card bills, recurring payments,
 * one-time transactions, and recurring transactions (weekly/monthly/annually).
 */
export function calculateDailyBalances(
  state: Pick<FinanceState,
    'payConfig' | 'dayOverrides' | 'paychecks' | 'creditCards' | 'monthlyBills' |
    'recurringPayments' | 'transactions' | 'realEstate' | 'brokerageMonthlyPct' |
    'holidays' | 'contributionLimits' | 'contributions'>,
  year: number,
  month: number,
  startingBalance: number,
): DailyBalanceEntry[] {
  const daysInMonth = getDaysInMonth(year, month);
  const entries: DailyBalanceEntry[] = [];
  let balance = startingBalance;

  const { monthlyPayDay, lastMonthlyPayYear, lastMonthlyPayMonth } = financeSettings();
  const payDay = state.payConfig.payDay ?? monthlyPayDay;
  const biweeklyStartDate = state.payConfig.biweeklyStartDate;
  const isBiweeklyMonth = biweeklyStartDate ? (() => {
    const biStart = new Date(biweeklyStartDate + 'T12:00:00');
    return new Date(year, month - 1, 1) >= new Date(biStart.getFullYear(), biStart.getMonth(), 1);
  })() : false;

  const biweeklyPayDays = isBiweeklyMonth
    ? getBiweeklyDatesInMonth(biweeklyStartDate!, year, month)
    : [];
  const { perCheck401k: auto401kPerCheck, perCheckHsa: autoHsaPerCheck } =
    isBiweeklyMonth ? getBiweeklyContribAmounts(state, year) : { perCheck401k: undefined, perCheckHsa: undefined };

  const biweeklyEffectiveRate = isBiweeklyMonth ? getEffectiveHourlyRate(state.payConfig, year, month) : 0;
  const biweeklyPayConfigForMonth = isBiweeklyMonth && biweeklyEffectiveRate !== state.payConfig.hourlyRate
    ? { ...state.payConfig, hourlyRate: biweeklyEffectiveRate }
    : state.payConfig;

  // In a fully biweekly year with 27 pay periods, scale each check down so the
  // annual total stays the same as a 26-check year. Only applies to years after
  // the transition year (where the partial biweekly count is intentionally low).
  const biweeklyNormFactor = (() => {
    if (!biweeklyStartDate || !isBiweeklyMonth) return 1;
    const biweeklyYear = new Date(biweeklyStartDate + 'T12:00:00').getFullYear();
    if (year <= biweeklyYear) return 1;
    let annualCount = 0;
    for (let m = 1; m <= 12; m++) annualCount += getBiweeklyDatesInMonth(biweeklyStartDate, year, m).length;
    return annualCount > 0 ? BIWEEKLY_CHECKS_PER_YEAR / annualCount : 1;
  })();

  const biweeklyCheckNet = isBiweeklyMonth
    ? calculateBiweeklyPaycheckNet(biweeklyPayConfigForMonth, { traditional401kPerCheck: auto401kPerCheck, hsaPerCheck: autoHsaPerCheck }, month, year) * biweeklyNormFactor
    : 0;

  // The very first biweekly check may be partial (started mid-pay-period):
  // prorate gross and per-check contributions to the workdays actually covered.
  const firstCheckDays = state.payConfig.firstCheckWorkDays ?? BIWEEKLY_DAYS_PER_CHECK;
  const firstCheckFraction = Math.min(1, Math.max(0, firstCheckDays / BIWEEKLY_DAYS_PER_CHECK));
  const biweeklyOrigin = biweeklyStartDate ? new Date(biweeklyStartDate + 'T12:00:00') : null;
  const firstCheckDay = biweeklyOrigin && firstCheckFraction < 1
    && biweeklyOrigin.getFullYear() === year && biweeklyOrigin.getMonth() + 1 === month
    ? biweeklyOrigin.getDate()
    : 0;
  const scale = (v: number | undefined) =>
    v != null ? Math.round(v * firstCheckFraction * 100) / 100 : undefined;
  const firstCheckNet = firstCheckDay > 0
    ? (state.payConfig.biweeklyNetAmount
        ? Math.round(state.payConfig.biweeklyNetAmount * firstCheckFraction * 100) / 100
        : calculateBiweeklyPaycheckNet(
            biweeklyPayConfigForMonth,
            { traditional401kPerCheck: scale(auto401kPerCheck), hsaPerCheck: scale(autoHsaPerCheck), workDays: firstCheckDays },
            month,
            year,
          ))
    : 0;

  const monthlyActive = year < lastMonthlyPayYear
    || (year === lastMonthlyPayYear && month <= lastMonthlyPayMonth);
  const autoPayNet = monthlyActive
    ? getMonthlyNetPay(state.payConfig, year, month, state.holidays ?? [])
    : 0;

  // House: from the purchase date on, Rent-category transactions stop firing and the
  // monthly ownership costs (mortgage P&I, HOA, property tax, insurance, maintenance)
  // fire instead, on the purchase date's day-of-month. Driven entirely by
  // state.realEstate, so moving the purchase date moves the rent → house handoff.
  const re = state.realEstate;
  const houseActive = !!re && re.purchaseDate !== '' && isOwnedMonth(re, year, month);
  const houseDay = houseActive ? Math.min(getMortgageInfo(re!).purchaseDay, daysInMonth) : 0;
  const houseCosts = houseActive ? getMonthlyOwnershipCosts(re!) : null;
  const mortgageActive = houseActive && isMortgageActiveMonth(re!, year, month);

  // Bucket each transaction's occurrences for this month once up front,
  // instead of rescanning every transaction against every day below — the
  // O(days × transactions) rescan was the dominant cost of this function
  // across a multi-decade simulation.
  const txnsByDay: Transaction[][] = Array.from({ length: daysInMonth + 1 }, () => []);
  for (const t of state.transactions) {
    if (t.category === 'Transfer') continue;
    for (const d of occurrenceDaysInMonth(t, year, month, daysInMonth)) {
      txnsByDay[d].push(t);
    }
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const events: CalendarEvent[] = [];
    const overridesForDay = (state.dayOverrides ?? []).filter(
      o => o.year === year && o.month === month && o.day === day
    );

    // Monthly paycheck on payDay
    if (day === payDay) {
      balance += applyEvent(events, overridesForDay, 'auto-paycheck-monthly', 'Paycheck (net)', autoPayNet);
    }

    // Biweekly paychecks on their schedule (additive with monthly)
    if (isBiweeklyMonth && biweeklyPayDays.includes(day)) {
      const isPartialFirst = day === firstCheckDay;
      const checkNet = isPartialFirst ? firstCheckNet : biweeklyCheckNet;
      const label = isPartialFirst ? `Paycheck (biweekly, ${firstCheckDays}-day)` : 'Paycheck (biweekly)';
      balance += applyEvent(events, overridesForDay, 'auto-paycheck-biweekly', label, checkNet);
    }

    // Manual/additional paychecks
    state.paychecks
      .filter(p => p.year === year && p.month === month && p.day === day)
      .forEach(p => {
        events.push({ label: 'Paycheck', amount: p.amount, paycheckId: p.id });
        balance += p.amount;
      });

    // Credit card bills on their due dates.
    // The statement that closed last month is due this month, so look up month-1.
    // Fall back to the card's monthlyBudget for months with no billed amount.
    state.creditCards.forEach(card => {
      if (card.dueDate === day) {
        const billMonth = month === 1 ? 12 : month - 1;
        const billYear = month === 1 ? year - 1 : year;
        const bill = state.monthlyBills.find(
          b => b.cardId === card.id && b.year === billYear && b.month === billMonth
        );
        if (bill) {
          // An explicit bill record (even $0, e.g. deliberately zeroed out from the day
          // view) always wins over the budget estimate below — it's a real recorded fact.
          if (bill.billedAmount > 0) {
            events.push({ label: card.name, amount: -bill.billedAmount, ccCardId: card.id });
            balance -= bill.billedAmount;
          }
        } else if (card.monthlyBudget && card.monthlyBudget > 0) {
          // Only fall back to budget if the bill month is on or after the card's opening month.
          // Before the card existed there's no statement, so no payment is due.
          const cardOpened = card.openedDate ? new Date(card.openedDate + 'T12:00:00') : null;
          const billDate = new Date(billYear, billMonth - 1, 1);
          if (!cardOpened || billDate >= new Date(cardOpened.getFullYear(), cardOpened.getMonth(), 1)) {
            events.push({ label: `${card.name} (budget)`, amount: -card.monthlyBudget, ccCardId: card.id });
            balance -= card.monthlyBudget;
          }
        }
      }
    });

    // Recurring payments (credit card related, monthly on dueDate)
    state.recurringPayments.forEach(r => {
      if (r.dueDate === day) {
        balance += applyEvent(events, overridesForDay, `recurring-${r.id}`, r.name, -r.amount);
      }
    });

    // Transactions (one-time + recurring: weekly/monthly/annually)
    for (const t of txnsByDay[day]) {
      // Rent ends at the house purchase date — ownership costs below replace it.
      if (re && re.purchaseDate !== '' && isRentCategory(t.category) && isOnOrAfterPurchase(re, year, month, day)) continue;
      events.push({ label: t.description || t.category, amount: t.amount, txId: t.id });
      balance += t.amount;
    }

    // House costs, itemized so each line is visible in the day grid
    if (houseCosts && day === houseDay) {
      const houseLines: [string, string, number][] = [
        ['house-mortgage', 'Mortgage (P&I)', mortgageActive ? houseCosts.mortgage : 0],
        ['house-hoa', 'HOA', houseCosts.hoa],
        ['house-propertytax', 'Property Tax', houseCosts.propertyTax],
        ['house-insurance', 'Home Insurance', houseCosts.insurance],
        ['house-maintenance', 'Home Maintenance', houseCosts.maintenance],
      ];
      for (const [sourceKey, label, amount] of houseLines) {
        if (amount <= 0) continue;
        balance += applyEvent(events, overridesForDay, sourceKey, label, -amount);
      }
    }

    // End-of-month brokerage: invest a % of whatever is left (only if positive).
    // Skip if user has manually logged a Brokerage transaction this month (it handles the deduction).
    if (day === daysInMonth) {
      const pct = state.brokerageMonthlyPct ?? 0;
      const hasBrokerageTransaction = state.transactions.some(
        t => t.category === 'Brokerage' && t.year === year && t.month === month
      );
      if (pct > 0 && balance > 0 && !hasBrokerageTransaction) {
        const invest = Math.round(balance * pct * 100) / 100;
        balance += applyEvent(events, overridesForDay, 'brokerage-autoinvest', 'Auto-Invest (Brokerage)', -invest);
      }
    }

    entries.push({ day, balance: Math.round(balance * 100) / 100, events });
  }

  return entries;
}

export interface ForwardBalanceResult {
  /** "YYYY-MM" → daily entries for that month */
  dailyBalances: Map<string, DailyBalanceEntry[]>;
  /** year → total brokerage invested that calendar year */
  yearlyBrokerage: Map<number, number>;
  /** year → net change in end-of-year cash balance (clamped to 0) */
  yearlySurplus: Map<number, number>;
  /** year → actual cash balance at end of year (can be negative) */
  yearlyCashEndBalance: Map<number, number>;
}

/**
 * Calculate balances forward from the current balance date.
 * Returns daily balances plus per-year brokerage and surplus aggregates
 * so callers don't need to re-scan events or re-run the simulation.
 */
export function calculateForwardBalances(
  state: Pick<FinanceState,
    'payConfig' | 'dayOverrides' | 'paychecks' | 'creditCards' | 'monthlyBills' |
    'recurringPayments' | 'transactions' | 'realEstate' | 'brokerageMonthlyPct' |
    'holidays' | 'contributionLimits' | 'contributions' | 'currentBalance' | 'currentBalanceDate'>,
  throughYear: number,
  throughMonth: number,
): ForwardBalanceResult {
  const dailyBalances = new Map<string, DailyBalanceEntry[]>();
  const yearlyBrokerage = new Map<number, number>();
  const yearlySurplus = new Map<number, number>();
  const yearlyCashEndBalance = new Map<number, number>();

  const [anchorYear, anchorMonth, anchorDay] = state.currentBalanceDate
    .split('-')
    .map(Number);

  let balance = state.currentBalance;
  let prevYearEndBal = balance;
  let y = anchorYear;
  let m = anchorMonth;

  while (y < throughYear || (y === throughYear && m <= throughMonth)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const entries = calculateDailyBalances(state, y, m, balance);

    // For the anchor month: currentBalance is the bank balance as of the END of
    // the anchor day — a Plaid sync (or a balance typed in from the bank app)
    // already includes that day's posted activity, so those events must not be
    // applied on top of it again. Offset against the anchor day's ending balance.
    if (y === anchorYear && m === anchorMonth) {
      const anchorDayEndBalance = entries[Math.min(anchorDay, entries.length) - 1]?.balance ?? balance;
      const offset = state.currentBalance - anchorDayEndBalance;
      for (const e of entries) {
        e.balance = Math.round((e.balance + offset) * 100) / 100;
      }
    }

    // Accumulate brokerage invested this month into the year bucket
    let monthBrokerage = 0;
    for (const entry of entries) {
      for (const ev of entry.events) {
        if (ev.label === 'Auto-Invest (Brokerage)') monthBrokerage += Math.abs(ev.amount);
      }
    }
    yearlyBrokerage.set(y, (yearlyBrokerage.get(y) ?? 0) + monthBrokerage);

    dailyBalances.set(key, entries);
    balance = entries[entries.length - 1]?.balance ?? balance;

    m++;
    if (m > 12) {
      yearlySurplus.set(y, Math.max(0, Math.round(balance - prevYearEndBal)));
      yearlyCashEndBalance.set(y, Math.round(balance * 100) / 100);
      prevYearEndBal = balance;
      m = 1; y++;
    }
  }

  // Record surplus for the final (possibly partial) year
  if (!yearlySurplus.has(y)) {
    yearlySurplus.set(y, Math.max(0, Math.round(balance - prevYearEndBal)));
    yearlyCashEndBalance.set(y, Math.round(balance * 100) / 100);
  }

  return { dailyBalances, yearlyBrokerage, yearlySurplus, yearlyCashEndBalance };
}

/**
 * Computes the annual pay schedule for each year in [fromYear, toYear].
 * Single source of truth used by NetWorthProjection and any other consumer
 * that needs per-year totals (401k, HSA, net pay, gross pay, FICA, etc.).
 * `fromYear` is treated as the current year for "already contributed" adjustments.
 */
export function calculateYearlySchedule(
  state: Pick<FinanceState, 'payConfig' | 'holidays' | 'contributionLimits' | 'contributions'>,
  fromYear: number,
  toYear: number,
): Record<number, YearlyPaySchedule> {
  const result: Record<number, YearlyPaySchedule> = {};
  const { contrib401kStartYear, defaultEmployee401kPct, defaultEmployerMatchPct } = financeSettings();

  const { payConfig } = state;
  const holidays = state.holidays ?? [];
  const biweeklyStartDate = payConfig.biweeklyStartDate ?? null;
  const biweeklyYear = biweeklyStartDate
    ? new Date(biweeklyStartDate + 'T12:00:00').getFullYear()
    : null;

  for (let yr = fromYear; yr <= toYear; yr++) {
    // Prorated per year — a partial first year of biweekly pay only banks a share
    // of the full annual employer HSA deposit (see getHsaEmployerContribution).
    const hsaEmployer = getHsaEmployerContribution(state, yr);
    const isFullyMonthly = !biweeklyStartDate || (biweeklyYear != null && yr < biweeklyYear);

    if (isFullyMonthly) {
      const first = payConfig.firstPayMonth ?? 1;
      const bds = Array.from({ length: 13 - first }, (_, i) =>
        calculateMonthlyPaycheck(payConfig, yr, first + i, holidays)
      );
      const trad401k = bds.reduce((s, b) => s + b.traditional401k, 0);
      const roth401k  = bds.reduce((s, b) => s + b.roth401k, 0);
      const hsa       = bds.reduce((s, b) => s + b.hsaContribution, 0);
      const rothIra   = bds.reduce((s, b) => s + b.rothIraContribution, 0);
      const annualGross = bds.reduce((s, b) => s + b.grossPay, 0);
      const employerMatch = yr < contrib401kStartYear ? 0 : ((payConfig.employerMatchPct ?? defaultEmployerMatchPct) / 100) * annualGross;
      result[yr] = {
        trad401k, roth401k, hsa, rothIra, employerMatch, hsaEmployer,
        benefits: 0, // benefit premiums are deducted from biweekly checks only
        investmentContribs: trad401k + roth401k + hsa + rothIra + employerMatch + hsaEmployer,
        netPay: bds.reduce((s, b) => s + b.netPay, 0),
        grossPay: annualGross,
        fica: bds.reduce((s, b) => s + (b.ficaWithheld ?? 0), 0),
      };
    } else {
      const checkCountFromMonth = getContribFromMonth(payConfig, yr);

      const rateFirst  = getEffectiveHourlyRate(payConfig, yr, 1);
      const rateSecond = getEffectiveHourlyRate(payConfig, yr, 7);

      let totalChecks = 0, checksFor401k = 0;
      let checksFirst = 0, checksSecond = 0;
      for (let m = 1; m <= 12; m++) {
        const c = getBiweeklyDatesInMonth(biweeklyStartDate!, yr, m).length;
        totalChecks += c;
        if (m >= checkCountFromMonth) checksFor401k += c;
        if (m < 7) checksFirst += c; else checksSecond += c;
      }

      // The very first biweekly check may be partial (started mid-pay-period).
      // Only the transition year contains it; count it fractionally for spreads.
      const firstCheckDays = payConfig.firstCheckWorkDays ?? BIWEEKLY_DAYS_PER_CHECK;
      const firstCheckFraction = Math.min(1, Math.max(0, firstCheckDays / BIWEEKLY_DAYS_PER_CHECK));
      const biweeklyStartMonth = new Date(biweeklyStartDate! + 'T12:00:00').getMonth() + 1;
      const hasPartialFirstCheck = biweeklyYear != null && yr === biweeklyYear && firstCheckFraction < 1;
      const checksFor401kEff = hasPartialFirstCheck && biweeklyStartMonth >= checkCountFromMonth
        ? checksFor401k - (1 - firstCheckFraction)
        : checksFor401k;

      const limitHsa  = getContributionLimit(state, 'HSA', yr);
      // Employee eligibility runs off contrib401kFromMonth (checkCountFromMonth above),
      // independent of the employer-match waiting period (contrib401kStartYear, used
      // only for employerMatchAnnual below). An explicit per-year contributionLimits
      // override is used directly as the target rather than capped by the standing
      // %-of-gross rate.
      const contribPct = (payConfig.employeeContrib401kPct ?? defaultEmployee401kPct) / 100;
      const grossFirst  = rateFirst  * payConfig.hoursPerDay * BIWEEKLY_DAYS_PER_CHECK;
      const grossSecond = rateSecond * payConfig.hoursPerDay * BIWEEKLY_DAYS_PER_CHECK;
      const limit401k   = getContributionLimit(state, '401k', yr);
      const baseGross   = checksSecond > 0 ? grossSecond : grossFirst;
      const hasExplicit401kLimit = state.contributionLimits?.[`${yr}-401k`] != null;
      const targetAnnual401k = hasExplicit401kLimit
        ? limit401k
        : Math.min(limit401k, contribPct * baseGross * BIWEEKLY_CHECKS_PER_YEAR);
      // Already-logged lump-sum contributions (e.g. maxed out early, outside payroll) reduce
      // what's left to withhold from paychecks, but the money was still invested this year —
      // added back onto trad401k/hsa below so the annual total doesn't drop it.
      const contributed401k = yr === fromYear ? getContributionsTotal(state, '401k', yr) : 0;
      const remaining401k = Math.max(0, targetAnnual401k - contributed401k);
      const manualPerCheck401k = getManualTrad401kPerCheck(payConfig, yr);
      const perCheck401kFirst  = manualPerCheck401k ?? (checksFor401k > 0 ? Math.round(remaining401k * (checksFirst  / Math.max(checksFor401kEff, 1)) / Math.max(checksFirst,  1) * 100) / 100 : 0);
      const perCheck401kSecond = manualPerCheck401k ?? (checksFor401k > 0 ? Math.round(remaining401k * (checksSecond / Math.max(checksFor401kEff, 1)) / Math.max(checksSecond, 1) * 100) / 100 : 0);

      const contributedHsa = yr === fromYear ? getContributionsTotal(state, 'HSA', yr) : 0;
      // Employer HSA deposits count toward the IRS limit — withhold only what's left.
      const remainingHsa = Math.max(0, limitHsa - hsaEmployer - contributedHsa);
      const perCheckHsa = checksFor401k > 0 ? Math.round(remainingHsa / checksFor401kEff * 100) / 100 : 0;

      const bdFirst  = calculateBiweeklyBreakdown({ ...payConfig, hourlyRate: rateFirst },  { traditional401kPerCheck: perCheck401kFirst,  hsaPerCheck: perCheckHsa }, undefined, yr);
      const bdSecond = calculateBiweeklyBreakdown({ ...payConfig, hourlyRate: rateSecond }, { traditional401kPerCheck: perCheck401kSecond, hsaPerCheck: perCheckHsa }, undefined, yr);

      let trad401k = bdFirst.traditional401k     * checksFirst + bdSecond.traditional401k     * checksSecond + contributed401k;
      let roth401k  = bdFirst.roth401k            * checksFirst + bdSecond.roth401k            * checksSecond;
      let hsa       = bdFirst.hsaContribution     * checksFirst + bdSecond.hsaContribution     * checksSecond + contributedHsa;
      let rothIra   = bdFirst.rothIraContribution * checksFirst + bdSecond.rothIraContribution * checksSecond;

      // Swap one full check for the partial first check: fewer workdays, prorated
      // per-check contributions, per-period withholding at the reduced gross.
      const bdPartial = hasPartialFirstCheck
        ? calculateBiweeklyBreakdown(
            { ...payConfig, hourlyRate: biweeklyStartMonth < 7 ? rateFirst : rateSecond },
            {
              traditional401kPerCheck: Math.round((biweeklyStartMonth < 7 ? perCheck401kFirst : perCheck401kSecond) * firstCheckFraction * 100) / 100,
              hsaPerCheck: Math.round(perCheckHsa * firstCheckFraction * 100) / 100,
              workDays: firstCheckDays,
            },
            biweeklyStartMonth,
            yr,
          )
        : null;
      if (bdPartial) {
        const bdFull = biweeklyStartMonth < 7 ? bdFirst : bdSecond;
        trad401k += bdPartial.traditional401k     - bdFull.traditional401k;
        roth401k  += bdPartial.roth401k            - bdFull.roth401k;
        hsa       += bdPartial.hsaContribution     - bdFull.hsaContribution;
        rothIra   += bdPartial.rothIraContribution - bdFull.rothIraContribution;
      }

      // In a fully biweekly year (not the transition year), normalize annual
      // totals to BIWEEKLY_CHECKS_PER_YEAR so a 27-period year doesn't inflate
      // the projected annual income — the salary is fixed, only the per-check
      // amount changes.
      const isFullBiweeklyYear = biweeklyYear == null || yr > biweeklyYear;
      const normFactor = isFullBiweeklyYear && totalChecks > 0
        ? BIWEEKLY_CHECKS_PER_YEAR / totalChecks
        : 1;

      let netPay = 0;
      let fica = 0;
      if (payConfig.biweeklyNetAmount) {
        netPay = payConfig.biweeklyNetAmount * totalChecks * normFactor;
        if (hasPartialFirstCheck) netPay -= payConfig.biweeklyNetAmount * (1 - firstCheckFraction);
      } else {
        for (let m = 1; m <= 12; m++) {
          const checksInMonth = getBiweeklyDatesInMonth(biweeklyStartDate!, yr, m).length;
          if (checksInMonth === 0) continue;
          const rate = m < 7 ? rateFirst : rateSecond;
          const perCheck401k = m < 7 ? perCheck401kFirst : perCheck401kSecond;
          const bd = calculateBiweeklyBreakdown(
            { ...payConfig, hourlyRate: rate },
            { traditional401kPerCheck: perCheck401k, hsaPerCheck: perCheckHsa },
            m,
            yr,
          );
          netPay += bd.netPay * checksInMonth;
          fica   += bd.ficaWithheld * checksInMonth;
          if (bdPartial && m === biweeklyStartMonth) {
            netPay += bdPartial.netPay       - bd.netPay;
            fica   += bdPartial.ficaWithheld - bd.ficaWithheld;
          }
        }
        netPay *= normFactor;
        fica   *= normFactor;
      }

      let grossPay = (grossFirst * checksFirst + grossSecond * checksSecond) * normFactor;
      if (bdPartial) grossPay += bdPartial.grossPay - (biweeklyStartMonth < 7 ? grossFirst : grossSecond);

      if (biweeklyYear != null && yr === biweeklyYear) {
        const firstMonthly = payConfig.firstPayMonth ?? 1;
        const biweeklyMonth = new Date(biweeklyStartDate! + 'T12:00:00').getMonth() + 1;
        for (let m = firstMonthly; m < biweeklyMonth; m++) {
          const mb = calculateMonthlyPaycheck(payConfig, yr, m, holidays);
          trad401k += mb.traditional401k;
          roth401k  += mb.roth401k;
          hsa       += mb.hsaContribution;
          rothIra   += mb.rothIraContribution;
          netPay    += mb.netPay;
          grossPay  += mb.grossPay;
          fica      += mb.ficaWithheld;
        }
      }

      // Every biweekly check (including a partial first check) carries the full
      // pre-tax benefits premium; mirrors the per-check netPay math above.
      const benefits = (payConfig.benefitsPerCheck ?? 0) * totalChecks * normFactor;

      // Match is a % of what was actually paid this year — a partial/transition year
      // only earns match on its real gross, not a full year of biweekly checks.
      const employerMatchAnnual = yr < contrib401kStartYear ? 0 : ((payConfig.employerMatchPct ?? defaultEmployerMatchPct) / 100) * grossPay;

      result[yr] = {
        trad401k, roth401k, hsa, rothIra,
        employerMatch: employerMatchAnnual,
        hsaEmployer,
        benefits,
        investmentContribs: trad401k + roth401k + hsa + rothIra + employerMatchAnnual + hsaEmployer,
        netPay,
        grossPay,
        fica,
      };
    }
  }
  return result;
}

/**
 * Full-year tax summary for a single year, built on calculateYearlySchedule so it stays
 * correct whether the year is fully monthly, fully biweekly, or a mixed transition year.
 * Federal withholding is recovered as a residual: every per-period netPay in tax.ts equals
 * gross − trad401k − roth401k − hsa − rothIra − benefits − fedTax − fica, and that identity still holds
 * once summed across the year, so there's no need to re-derive fedTax period by period here.
 */
export function calculateAnnualTaxSummary(
  state: Pick<FinanceState, 'payConfig' | 'holidays' | 'contributionLimits' | 'contributions'>,
  year: number,
): AnnualTaxSummary {
  const sched = calculateYearlySchedule(state, year, year)[year];

  const totalWithheld = Math.round(
    (sched.grossPay - sched.trad401k - sched.roth401k - sched.hsa - sched.rothIra - sched.benefits - sched.netPay - sched.fica) * 100
  ) / 100;

  const taxableIncomeActual = Math.max(0, sched.grossPay - sched.trad401k - sched.hsa - sched.benefits - getStandardDeduction(year));
  const taxOwedActual = calculateAnnualFederalTax(taxableIncomeActual, state.payConfig.filingStatus);
  const refund = Math.round((totalWithheld - taxOwedActual) * 100) / 100;

  return {
    annualGross: Math.round(sched.grossPay * 100) / 100,
    annual401kTraditional: sched.trad401k,
    annual401kRoth: sched.roth401k,
    annualHSA: sched.hsa,
    annualRothIRA: sched.rothIra,
    annualBenefits: Math.round(sched.benefits * 100) / 100,
    totalWithheld,
    taxableIncomeActual: Math.round(taxableIncomeActual * 100) / 100,
    taxOwedActual: Math.round(taxOwedActual * 100) / 100,
    annualFica: Math.round(sched.fica * 100) / 100,
    refund,
    totalInvested: sched.trad401k + sched.roth401k + sched.hsa + sched.rothIra,
  };
}
