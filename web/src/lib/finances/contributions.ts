import type { AccountType, FinanceState } from '@/lib/finances-types';
import { MS_PER_DAY, BIWEEKLY_CHECKS_PER_YEAR, BIWEEKLY_DAYS_PER_CHECK } from './constants';
import { getBiweeklyDatesInMonth } from './tax';
import { contribSettings, financeSettings, requireBirthday } from '@/lib/clientSettings';

/**
 * Employer HSA deposits land per (biweekly) paycheck, so a year where biweekly pay
 * only started partway through only banks a prorated share of `hsaEmployerAnnual` —
 * not the full amount. `hsaEmployerAnnual` represents a full 26-check year; years
 * before biweekly pay starts get 0, the transition year gets its actual check count
 * (including a fractional first check), and every full year after gets the whole amount.
 */
export function getHsaEmployerContribution(state: Pick<FinanceState, 'payConfig'>, year: number): number {
  const annual = financeSettings().hsaEmployerAnnual ?? 0;
  if (annual <= 0) return 0;

  const { payConfig } = state;
  if (!payConfig.biweeklyStartDate) return annual;

  const biweeklyStartYear = new Date(payConfig.biweeklyStartDate + 'T12:00:00').getFullYear();
  if (year < biweeklyStartYear) return 0;

  let numChecks = 0;
  for (let m = 1; m <= 12; m++) {
    numChecks += getBiweeklyDatesInMonth(payConfig.biweeklyStartDate, year, m).length;
  }
  const firstCheckFraction = Math.min(1, Math.max(0,
    (payConfig.firstCheckWorkDays ?? BIWEEKLY_DAYS_PER_CHECK) / BIWEEKLY_DAYS_PER_CHECK));
  if (year === biweeklyStartYear && firstCheckFraction < 1) {
    numChecks -= 1 - firstCheckFraction;
  }

  return Math.round(annual * (numChecks / BIWEEKLY_CHECKS_PER_YEAR) * 100) / 100;
}

function lookupLimit(limits: Record<number, number>, year: number): number {
  if (limits[year] != null) return limits[year];
  const knownYears = Object.keys(limits).map(Number).sort((a, b) => a - b);
  if (knownYears.length < 2) return knownYears.length === 1 ? limits[knownYears[0]] : 0;
  const firstYear = knownYears[0];
  const lastYear  = knownYears[knownYears.length - 1];
  const annualIncrement = (limits[lastYear] - limits[firstYear]) / (lastYear - firstYear);
  return Math.round(limits[lastYear] + annualIncrement * (year - lastYear));
}

/**
 * HSA limit switches from family to self-only coverage at age 26 (aging off a
 * parent's family plan). The turn-26 year is prorated by month — IRS limits
 * are determined by coverage type per month, not a clean annual cutover.
 */
function getHsaLimit(year: number): number {
  const cs = contribSettings();
  const { hsaIndividualFromYear, hsaIndividualFromMonth } = financeSettings();
  const { birthYear, birthMonth } = requireBirthday();

  // Explicit plan change (e.g. left the family plan early): individual limit
  // from this year/month on. 0 = not set, fall through to the automatic
  // age-26 switch below. The transition year is prorated the IRS way: the
  // coverage type on the 1st of each month determines that month's slice,
  // so fromMonth = first month whose 1st falls under individual coverage.
  if (hsaIndividualFromYear > 0 && year >= hsaIndividualFromYear) {
    const fromMonth = year === hsaIndividualFromYear
      ? Math.min(12, Math.max(1, hsaIndividualFromMonth || 1))
      : 1;
    const individualLimit = lookupLimit(cs.hsaLimitsIndividual, year);
    if (fromMonth <= 1) return individualLimit;
    const monthsFamily = fromMonth - 1;
    const familyLimit = lookupLimit(cs.hsaLimits, year);
    return Math.round((monthsFamily * familyLimit + (12 - monthsFamily) * individualLimit) / 12 * 100) / 100;
  }

  const turn26Year = birthYear + 26;

  if (year < turn26Year) return lookupLimit(cs.hsaLimits, year);
  if (year > turn26Year) return lookupLimit(cs.hsaLimitsIndividual, year);

  const monthsFamily = Math.min(12, Math.max(0, birthMonth - 1));
  const monthsIndividual = 12 - monthsFamily;
  const familyLimit = lookupLimit(cs.hsaLimits, year);
  const individualLimit = lookupLimit(cs.hsaLimitsIndividual, year);
  return Math.round((monthsFamily * familyLimit + monthsIndividual * individualLimit) / 12);
}

export function getContributionLimit(
  state: Pick<FinanceState, 'contributionLimits'>,
  accountType: AccountType,
  year: number,
): number {
  const override = state.contributionLimits?.[`${year}-${accountType}`];
  if (override != null) return override;

  if (accountType === 'HSA') return getHsaLimit(year);

  const cs = contribSettings();
  const limits: Record<number, number> =
    accountType === 'Roth IRA' ? cs.rothIraLimits
    : accountType === '401k'   ? cs.k401Limits
    : {};

  return lookupLimit(limits, year);
}

export function getContributionsTotal(
  state: Pick<FinanceState, 'contributions'>,
  accountType: AccountType,
  year: number,
): number {
  return (state.contributions ?? [])
    .filter((c) => c.accountType === accountType && c.year === year)
    .reduce((sum, c) => sum + c.amount, 0);
}

export function getLifetimeContributionsTotal(
  state: Pick<FinanceState, 'contributions'>,
  accountType: AccountType,
): number {
  return (state.contributions ?? [])
    .filter((c) => c.accountType === accountType)
    .reduce((sum, c) => sum + c.amount, 0);
}

export function getDaysLeftInYear(year: number): number {
  const now = new Date();
  const endOfYear = new Date(year, 11, 31);
  if (now.getFullYear() !== year) return year > now.getFullYear() ? 365 : 0;
  const diff = Math.ceil((endOfYear.getTime() - now.getTime()) / MS_PER_DAY);
  return Math.max(0, diff);
}

/**
 * Monthly contribution needed to max out by year-end, spread over the
 * remaining months (inclusive of the current month). Returns 0 when there is
 * no limit set, the user is already at/over the limit, or the year is done.
 */
export function getPlannedMonthlyContribution(
  state: Pick<FinanceState, 'contributionLimits' | 'contributions' | 'payConfig'>,
  accountType: AccountType,
  year: number,
): number {
  const limit = getContributionLimit(state, accountType, year);
  if (limit <= 0) return 0;
  const contributed = getContributionsTotal(state, accountType, year);
  // Employer HSA deposits count toward the IRS limit, so they shrink what the
  // user still needs to contribute themselves.
  const employer = accountType === 'HSA' ? getHsaEmployerContribution(state, year) : 0;
  const remaining = limit - contributed - employer;
  if (remaining <= 0) return 0;

  const now = new Date();
  let monthsLeft: number;
  if (now.getFullYear() < year) monthsLeft = 12;
  else if (now.getFullYear() > year) monthsLeft = 0;
  else monthsLeft = 12 - (now.getMonth() + 1) + 1;

  if (monthsLeft <= 0) return 0;
  return remaining / monthsLeft;
}
