import type { Debt, FinanceState, YearlyPaySchedule } from '@/lib/finances-types';

/**
 * "What to fund next" — a common, general-purpose order for where each new dollar
 * goes (emergency cushion → free employer money → expensive debt → full emergency
 * fund → tax-advantaged accounts → taxable). It's an educational checklist built
 * from the user's own numbers, not personalized advice: real situations (job
 * stability, income limits, plan fees, goals) can reasonably change the order.
 */

export type StepStatus = 'done' | 'next' | 'todo' | 'waiting' | 'skipped';

export interface FundStep {
  id: string;
  title: string;
  status: StepStatus;
  /** Progress toward this step's target, 0–1; null when progress doesn't apply. */
  progress: number | null;
  current?: number;
  target?: number;
  /** One line on where the user stands, built from their numbers. */
  detail: string;
  /** Why this step sits where it does in the order. */
  why: string;
  /** Where in the dashboard to act on it. */
  href?: string;
}

/** Interest rates at or above this are treated as "pay down before investing more". */
export const HIGH_INTEREST_PCT = 8;
/** Between this and HIGH_INTEREST_PCT is a judgment call (roughly expected market returns). */
export const MODERATE_INTEREST_PCT = 4;

export interface FundNextInput {
  year: number;
  /** Bank cash available as an emergency fund. */
  cash: number;
  monthlyExpenses: number;
  starterMonths: number;
  emergencyMonths: number;
  debts: Debt[];
  /** null when the plan year has no schedule (e.g. no pay configured). */
  schedule: YearlyPaySchedule | null;
  /** Employee 401k contribution rate the user has configured, % of gross. */
  employee401kPct: number;
  employerMatchPct: number;
  /** First year the employer match applies. */
  matchStartYear: number;
  limits: { k401: number; hsa: number; rothIra: number };
  /** Logged contributions for the plan year (outside payroll). */
  logged: { k401: number; hsa: number; rothIra: number };
  hsaEmployer: number;
}

const fmt = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Monthly cost of a recurring transaction, as of `today`; 0 once it has ended. */
function monthlyCost(t: FinanceState['transactions'][number], today: string): number {
  if (t.endDate && t.endDate < today) return 0;
  const amt = Math.abs(t.amount);
  switch (t.recurrence) {
    case 'monthly': return amt;
    case 'weekly': return (amt * 52) / 12;
    case 'annually': return amt / 12;
    default: return 0;
  }
}

/**
 * Typical monthly spending, using the same ingredients as the Net Worth projection:
 * the card spend budget (or its override), recurring payments, and recurring
 * bank-paid expenses (rent, utilities…). One-off purchases are ignored.
 */
export function estimateMonthlyExpenses(
  state: Pick<FinanceState, 'creditCards' | 'recurringPayments' | 'transactions' | 'spendBudgetOverride'>,
  today: string,
): number {
  const cardBudget = state.spendBudgetOverride && state.spendBudgetOverride > 0
    ? state.spendBudgetOverride
    : state.creditCards.reduce((s, c) => s + (c.monthlyBudget ?? 0), 0);
  const recurring = state.recurringPayments.reduce((s, r) => s + Math.max(0, r.amount), 0);
  const recurringTx = state.transactions
    .filter((t) => t.category !== 'Transfer' && t.amount < 0 && t.recurrence !== 'once')
    .reduce((s, t) => s + monthlyCost(t, today), 0);
  return Math.round((cardBudget + recurring + recurringTx) * 100) / 100;
}

export function buildFundNextSteps(input: FundNextInput): FundStep[] {
  const {
    year, cash, monthlyExpenses, starterMonths, emergencyMonths, debts, schedule,
    employee401kPct, employerMatchPct, matchStartYear, limits, logged, hsaEmployer,
  } = input;

  const steps: FundStep[] = [];
  const noExpenses = monthlyExpenses <= 0;

  // 1. Starter emergency fund
  const starterTarget = monthlyExpenses * starterMonths;
  steps.push({
    id: 'starter-emergency',
    title: 'Starter emergency fund',
    status: noExpenses ? 'todo' : cash >= starterTarget ? 'done' : 'todo',
    progress: noExpenses ? null : clamp01(cash / starterTarget),
    current: cash,
    target: starterTarget,
    detail: noExpenses
      ? 'Set your monthly expenses below so this can be measured.'
      : `${fmt(cash)} in the bank vs a ${fmt(starterTarget)} cushion (${starterMonths} month${starterMonths === 1 ? '' : 's'} of expenses).`,
    why: 'A small cash buffer keeps a surprise bill from turning into credit card debt or a forced sale of investments.',
    href: '/finances/accounts',
  });

  // 2. Employer 401k match
  const hasMatch = employerMatchPct > 0;
  const matchEligible = year >= matchStartYear;
  const matchMet = employee401kPct >= employerMatchPct;
  steps.push({
    id: 'employer-match',
    title: 'Get the full 401k employer match',
    status: !hasMatch ? 'skipped' : !matchEligible ? 'waiting' : matchMet ? 'done' : 'todo',
    progress: hasMatch && matchEligible ? clamp01(employee401kPct / employerMatchPct) : null,
    detail: !hasMatch
      ? 'No employer match is configured.'
      : !matchEligible
        ? `The match starts in ${matchStartYear}. Plan to contribute at least ${employerMatchPct}% of pay from then on.`
        : matchMet
          ? `You contribute ${employee401kPct}% and the match is ${employerMatchPct}%, so you get all of it${schedule ? ` (about ${fmt(schedule.employerMatch)} in ${year})` : ''}.`
          : `You contribute ${employee401kPct}% but the match goes up to ${employerMatchPct}%. Raising it captures the rest.`,
    why: 'A match is an instant return on your contribution, which almost no investment or debt payoff can beat.',
    href: '/finances/cash-flow',
  });

  // 3. High-interest debt
  const high = debts.filter((d) => d.balance > 0 && (d.interestRate ?? 0) >= HIGH_INTEREST_PCT);
  const unknownRate = debts.filter((d) => d.balance > 0 && d.interestRate == null);
  const highTotal = high.reduce((s, d) => s + d.balance, 0);
  steps.push({
    id: 'high-interest-debt',
    title: `Pay off debt at ${HIGH_INTEREST_PCT}%+ interest`,
    status: high.length > 0 ? 'todo' : 'done',
    progress: null,
    current: highTotal,
    detail: high.length > 0
      ? `${fmt(highTotal)} across ${high.map((d) => `${d.name} (${d.interestRate}%)`).join(', ')}. Paying the highest rate first saves the most.`
      : unknownRate.length > 0
        ? `No high-interest debt found, but ${unknownRate.map((d) => d.name).join(', ')} ha${unknownRate.length === 1 ? 's' : 've'} no interest rate set.`
        : 'No high-interest debt. If you carry a credit card balance month to month, add it as a debt on Net Worth.',
    why: `Paying off a ${HIGH_INTEREST_PCT}%+ loan is a guaranteed return at that rate, which is better than the market's long-run average after taxes and risk.`,
    href: '/finances/net-worth',
  });

  // 4. Full emergency fund
  const fullTarget = monthlyExpenses * emergencyMonths;
  steps.push({
    id: 'full-emergency',
    title: 'Full emergency fund',
    status: noExpenses ? 'todo' : cash >= fullTarget ? 'done' : 'todo',
    progress: noExpenses ? null : clamp01(cash / fullTarget),
    current: cash,
    target: fullTarget,
    detail: noExpenses
      ? 'Set your monthly expenses below so this can be measured.'
      : cash >= fullTarget
        ? `${fmt(cash)} covers ${(cash / monthlyExpenses).toFixed(1)} months of expenses. Cash beyond ${fmt(fullTarget)} could be invested.`
        : `${fmt(cash)} of ${fmt(fullTarget)} (${emergencyMonths} months). ${fmt(fullTarget - cash)} to go.`,
    why: '3 to 6 months of expenses in a high-yield savings account covers a job loss without selling investments at a bad time.',
    href: '/finances/accounts',
  });

  // 5–7. Tax-advantaged accounts. Planned payroll amounts come from the pay schedule
  // (which already folds in logged lump sums for 401k/HSA); Roth IRA is often funded
  // by hand, so take whichever of the plan or the log is larger.
  const accountStep = (
    id: string, title: string, limit: number, planned: number, extra: number, why: string, href: string,
  ): FundStep => {
    if (limit <= 0) {
      return { id, title, status: 'skipped', progress: null, detail: 'No contribution limit is set for this year.', why, href };
    }
    const total = planned + extra;
    const left = Math.max(0, limit - total);
    return {
      id, title,
      status: left <= 0.5 ? 'done' : 'todo',
      progress: clamp01(total / limit),
      current: total,
      target: limit,
      detail: left <= 0.5
        ? `On track to max it: ${fmt(total)} of ${fmt(limit)} for ${year}.`
        : `${fmt(total)} of ${fmt(limit)} planned for ${year}. ${fmt(left)} of room left${extra > 0 ? ` (includes ${fmt(extra)} from your employer)` : ''}.`,
      why,
      href,
    };
  };

  const plannedHsa = schedule ? schedule.hsa : logged.hsa;
  steps.push(accountStep(
    'hsa', 'Max out your HSA', limits.hsa, plannedHsa, hsaEmployer,
    'An HSA is the only account that is tax-free going in, while growing, and coming out (for medical costs). It needs a high-deductible health plan.',
    '/finances/roth',
  ));

  const plannedRoth = Math.max(schedule?.rothIra ?? 0, logged.rothIra);
  steps.push(accountStep(
    'roth-ira', 'Max out a Roth IRA', limits.rothIra, plannedRoth, 0,
    `Roth growth is never taxed. For a given year you can contribute until the tax deadline the next April. High earners may be over the income limit and need a "backdoor" Roth instead.`,
    '/finances/roth',
  ));

  const planned401k = schedule ? schedule.trad401k + schedule.roth401k : logged.k401;
  steps.push(accountStep(
    '401k-max', 'Max out your 401k', limits.k401, planned401k, 0,
    'Beyond the match, a 401k still shelters more money from tax each year than an IRA allows.',
    '/finances/cash-flow',
  ));

  // 8. Moderate-interest debt (judgment call)
  const moderate = debts.filter(
    (d) => d.balance > 0 && d.interestRate != null && d.interestRate >= MODERATE_INTEREST_PCT && d.interestRate < HIGH_INTEREST_PCT,
  );
  const moderateTotal = moderate.reduce((s, d) => s + d.balance, 0);
  steps.push({
    id: 'moderate-debt',
    title: `Consider extra payments on ${MODERATE_INTEREST_PCT}–${HIGH_INTEREST_PCT}% debt`,
    status: moderate.length > 0 ? 'todo' : 'skipped',
    progress: null,
    current: moderateTotal,
    detail: moderate.length > 0
      ? `${fmt(moderateTotal)} across ${moderate.map((d) => `${d.name} (${d.interestRate}%)`).join(', ')}.`
      : `No debt in the ${MODERATE_INTEREST_PCT}–${HIGH_INTEREST_PCT}% range.`,
    why: 'At these rates, paying down debt and investing in a taxable account give similar expected results. Paying debt is the lower-risk choice.',
    href: '/finances/net-worth',
  });

  // 9. Taxable brokerage — always the last stop
  steps.push({
    id: 'taxable',
    title: 'Invest the rest in a taxable brokerage',
    status: 'todo',
    progress: null,
    detail: 'Anything left after the steps above. Broad, low-cost index funds are the usual default.',
    why: 'No contribution limits and you can withdraw any time, but gains and dividends are taxed.',
    href: '/finances/cash-flow',
  });

  // The first unfinished step (that isn't waiting/skipped) is the one to work on now.
  const next = steps.find((s) => s.status === 'todo');
  if (next) next.status = 'next';
  return steps;
}
