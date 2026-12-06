import { create } from "zustand";
import type { FinanceState, FinanceAction, Transaction, DayOverride } from "@/lib/finances-types";
import { healthRequest } from "@/lib/api";
import { financeSettings } from "@/lib/clientSettings";

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const defaultState: FinanceState = {
  activeYear: new Date().getFullYear(),
  creditCards: [],
  monthlyBills: [],
  recurringPayments: [],
  paychecks: [],
  transactions: [],
  currentBalance: 0,
  currentBalanceDate: todayISO(),
  payConfig: {
    hourlyRate: 0,
    hoursPerDay: 0,
    payDay: undefined,
    filingStatus: "single",
    traditional401k: 0,
    roth401k: 0,
    hsaMonthly: 0,
    rothIraMonthly: 0,
    employeeContrib401kPct: financeSettings().defaultEmployee401kPct,
    employerMatchPct: financeSettings().defaultEmployerMatchPct,
    ficaStartDate: "2027-10-01",
  },
  holidays: [],
  rothSnapshots: [],
  plaidAccounts: [],
  budgets: [],
  debts: [],
  contributions: [],
  dayOverrides: [],
  hsaEmployerCashBalance: 131.21,
  hsaEmployerCashPerCheck: 23,
  manualAccounts: [],
  fundNext: { starterMonths: 1, emergencyMonths: 6, monthlyExpensesOverride: 0 },
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Manual-account edits shift the cash anchor by the change, keeping its date —
 *  the cash-flow sim runs forward from currentBalance, which includes them. */
function shiftCash(state: FinanceState, delta: number): Pick<FinanceState, "currentBalance"> {
  return { currentBalance: round2(state.currentBalance + delta) };
}

function financeReducer(state: FinanceState, action: FinanceAction): FinanceState {
  switch (action.type) {
    case "SET_YEAR":
      return { ...state, activeYear: action.year };
    case "ADD_CARD":
      return { ...state, creditCards: [...state.creditCards, action.card] };
    case "EDIT_CARD":
      return {
        ...state,
        creditCards: state.creditCards.map((c) => (c.id === action.card.id ? action.card : c)),
      };
    case "DELETE_CARD":
      return {
        ...state,
        creditCards: state.creditCards.filter((c) => c.id !== action.cardId),
        monthlyBills: state.monthlyBills.filter((b) => b.cardId !== action.cardId),
      };
    case "SET_BILL": {
      const exists = state.monthlyBills.find(
        (b) => b.cardId === action.bill.cardId && b.year === action.bill.year && b.month === action.bill.month,
      );
      if (exists) {
        return {
          ...state,
          monthlyBills: state.monthlyBills.map((b) =>
            b.cardId === action.bill.cardId && b.year === action.bill.year && b.month === action.bill.month
              ? action.bill
              : b,
          ),
        };
      }
      return { ...state, monthlyBills: [...state.monthlyBills, action.bill] };
    }
    case "DELETE_BILL":
      return {
        ...state,
        monthlyBills: state.monthlyBills.filter(
          (b) => !(b.cardId === action.cardId && b.year === action.year && b.month === action.month),
        ),
      };
    case "ADD_RECURRING":
      return { ...state, recurringPayments: [...state.recurringPayments, action.payment] };
    case "DELETE_RECURRING":
      return { ...state, recurringPayments: state.recurringPayments.filter((r) => r.id !== action.id) };
    case "ADD_PAYCHECK":
      // Recording a real paycheck is also the "a paycheck happened" signal for the
      // employer's HSA cash deposit — bump it here so every entry point (calendar,
      // day-detail modal) picks it up without each caller remembering to.
      return {
        ...state,
        paychecks: [...state.paychecks, action.paycheck],
        hsaEmployerCashBalance:
          Math.round(((state.hsaEmployerCashBalance ?? 0) + (state.hsaEmployerCashPerCheck ?? 0)) * 100) / 100,
      };
    case "UPDATE_PAYCHECK":
      return {
        ...state,
        paychecks: state.paychecks.map((p) => (p.id === action.paycheck.id ? action.paycheck : p)),
      };
    case "DELETE_PAYCHECK":
      return { ...state, paychecks: state.paychecks.filter((p) => p.id !== action.id) };
    case "ADD_TRANSACTION":
      return { ...state, transactions: [...state.transactions, action.transaction] };
    case "UPDATE_TRANSACTION":
      return {
        ...state,
        transactions: state.transactions.map((t) => (t.id === action.transaction.id ? action.transaction : t)),
      };
    case "DELETE_TRANSACTION":
      return { ...state, transactions: state.transactions.filter((t) => t.id !== action.id) };
    case "SET_DAY_OVERRIDE": {
      const matches = (o: DayOverride) =>
        o.year === action.override.year && o.month === action.override.month &&
        o.day === action.override.day && o.sourceKey === action.override.sourceKey;
      const exists = state.dayOverrides.some(matches);
      return {
        ...state,
        dayOverrides: exists
          ? state.dayOverrides.map((o) => (matches(o) ? action.override : o))
          : [...state.dayOverrides, action.override],
      };
    }
    case "DELETE_DAY_OVERRIDE":
      return { ...state, dayOverrides: state.dayOverrides.filter((o) => o.id !== action.id) };
    case "SET_CURRENT_BALANCE":
      return { ...state, currentBalance: action.balance, currentBalanceDate: action.date };
    case "SET_PAY_CONFIG":
      return { ...state, payConfig: action.config };
    case "ADD_HOLIDAY":
      return { ...state, holidays: [...(state.holidays ?? []), action.holiday] };
    case "DELETE_HOLIDAY":
      return { ...state, holidays: (state.holidays ?? []).filter((h) => h.id !== action.id) };
    case "SET_HOLIDAYS":
      return { ...state, holidays: action.holidays };
    case "ADD_ROTH_SNAPSHOT":
      return { ...state, rothSnapshots: [action.snapshot, ...state.rothSnapshots] };
    case "DELETE_ROTH_SNAPSHOT":
      return { ...state, rothSnapshots: state.rothSnapshots.filter((s) => s.id !== action.id) };
    case "UPDATE_ROTH_PRICES": {
      return {
        ...state,
        rothSnapshots: state.rothSnapshots.map((snap) => {
          if (snap.id !== action.snapshotId) return snap;
          const updatedHoldings = snap.holdings.map((h) => {
            const quote = action.quotes[h.symbol];
            if (!quote) return h;
            const currentValue = h.quantity * quote.price;
            const gainLoss = currentValue - h.costBasis;
            const gainLossPercent = h.costBasis ? (gainLoss / h.costBasis) * 100 : 0;
            return {
              ...h,
              lastPrice: quote.price,
              currentValue,
              gainLoss,
              gainLossPercent: Math.round(gainLossPercent * 100) / 100,
            };
          });
          const totalValue = updatedHoldings.reduce((s, h) => s + h.currentValue, 0);
          const totalCostBasis = updatedHoldings.reduce((s, h) => s + h.costBasis, 0);
          const totalGainLoss = updatedHoldings.reduce((s, h) => s + h.gainLoss, 0);
          return {
            ...snap,
            holdings: updatedHoldings,
            totalValue,
            totalCostBasis,
            totalGainLoss,
            lastRefreshedAt: new Date().toISOString(),
          };
        }),
      };
    }
    case "UPDATE_HOLDING_COST_BASIS": {
      return {
        ...state,
        rothSnapshots: state.rothSnapshots.map((snap) => {
          if (snap.id !== action.snapshotId) return snap;
          const updatedHoldings = snap.holdings.map((h) => {
            if (h.symbol !== action.symbol) return h;
            const costBasis = action.costBasis;
            const gainLoss = h.currentValue - costBasis;
            const gainLossPercent = costBasis ? (gainLoss / costBasis) * 100 : 0;
            return {
              ...h,
              costBasis,
              gainLoss,
              gainLossPercent: Math.round(gainLossPercent * 100) / 100,
            };
          });
          const totalCostBasis = updatedHoldings.reduce((s, h) => s + h.costBasis, 0);
          const totalGainLoss = updatedHoldings.reduce((s, h) => s + h.gainLoss, 0);
          return { ...snap, holdings: updatedHoldings, totalCostBasis, totalGainLoss };
        }),
      };
    }
    case "SET_ALGORITHM_CACHE":
      return { ...state, algorithmCache: action.cache };
    case "SET_ALGORITHM_RESULT":
      return { ...state, algorithmResult: action.result };
    case "CLEAR_ALGORITHM_DATA":
      return { ...state, algorithmCache: undefined, algorithmResult: undefined };
    case "ADD_PLAID_ACCOUNT": {
      const existing = state.plaidAccounts ?? [];
      if (existing.some((a) => a.id === action.account.id)) {
        return {
          ...state,
          plaidAccounts: existing.map((a) => (a.id === action.account.id ? action.account : a)),
        };
      }
      return { ...state, plaidAccounts: [...existing, action.account] };
    }
    case "REMOVE_PLAID_ACCOUNT":
      return { ...state, plaidAccounts: (state.plaidAccounts ?? []).filter((a) => a.id !== action.id) };
    case "UPDATE_PLAID_ACCOUNT":
      return {
        ...state,
        plaidAccounts: (state.plaidAccounts ?? []).map((a) => {
          if (a.id !== action.account.id) return a;
          // The accounts endpoint carries no balances — keep the last synced ones.
          const prev = new Map(a.accounts.map((x) => [x.id, x.balance]));
          return {
            ...action.account,
            accounts: action.account.accounts.map((x) => ({ ...x, balance: x.balance ?? prev.get(x.id) ?? null })),
          };
        }),
      };
    case "SET_PLAID_BALANCES":
      return {
        ...state,
        plaidAccounts: (state.plaidAccounts ?? []).map((a) => ({
          ...a,
          accounts: a.accounts.map((x) => (x.id in action.balances ? { ...x, balance: action.balances[x.id] } : x)),
        })),
      };
    case "ADD_MANUAL_ACCOUNT":
      return {
        ...state,
        manualAccounts: [...(state.manualAccounts ?? []), action.account],
        ...shiftCash(state, action.account.balance),
      };
    case "EDIT_MANUAL_ACCOUNT": {
      const prev = (state.manualAccounts ?? []).find((a) => a.id === action.account.id);
      return {
        ...state,
        manualAccounts: (state.manualAccounts ?? []).map((a) => (a.id === action.account.id ? action.account : a)),
        ...shiftCash(state, action.account.balance - (prev?.balance ?? 0)),
      };
    }
    case "DELETE_MANUAL_ACCOUNT": {
      const prev = (state.manualAccounts ?? []).find((a) => a.id === action.id);
      return {
        ...state,
        manualAccounts: (state.manualAccounts ?? []).filter((a) => a.id !== action.id),
        ...shiftCash(state, -(prev?.balance ?? 0)),
      };
    }
    case "SET_BUDGET": {
      const budgets = state.budgets ?? [];
      const exists = budgets.find((b) => b.id === action.budget.id);
      if (exists) {
        return { ...state, budgets: budgets.map((b) => (b.id === action.budget.id ? action.budget : b)) };
      }
      return { ...state, budgets: [...budgets, action.budget] };
    }
    case "DELETE_BUDGET":
      return { ...state, budgets: (state.budgets ?? []).filter((b) => b.id !== action.id) };
    case "ADD_DEBT":
      return { ...state, debts: [...(state.debts ?? []), action.debt] };
    case "EDIT_DEBT":
      return {
        ...state,
        debts: (state.debts ?? []).map((d) => (d.id === action.debt.id ? action.debt : d)),
      };
    case "DELETE_DEBT":
      return { ...state, debts: (state.debts ?? []).filter((d) => d.id !== action.id) };
    case "ADD_CONTRIBUTION":
      return { ...state, contributions: [...(state.contributions ?? []), action.contribution] };
    case "EDIT_CONTRIBUTION":
      return {
        ...state,
        contributions: (state.contributions ?? []).map((c) => (c.id === action.contribution.id ? action.contribution : c)),
      };
    case "DELETE_CONTRIBUTION":
      return { ...state, contributions: (state.contributions ?? []).filter((c) => c.id !== action.id) };
    case "SET_CONTRIBUTION_LIMIT":
      return {
        ...state,
        contributionLimits: {
          ...(state.contributionLimits ?? {}),
          [`${action.year}-${action.accountType}`]: action.limit,
        },
      };
    case "IMPORT_PLAID_TRANSACTIONS": {
      const existingIds = new Set(state.transactions.map((t) => t.plaidTransactionId).filter(Boolean));
      const newTxns = action.transactions.filter(
        (t) => !t.plaidTransactionId || !existingIds.has(t.plaidTransactionId),
      );
      return { ...state, transactions: [...state.transactions, ...newTxns] };
    }
    case "SET_REAL_ESTATE":
      return { ...state, realEstate: action.config };
    case "SET_SPEND_BUDGET":
      return { ...state, spendBudgetOverride: action.amount && action.amount > 0 ? action.amount : undefined };
    case "SET_BROKERAGE_PCT":
      return { ...state, brokerageMonthlyPct: action.pct > 0 ? action.pct : undefined };
    case "SET_HSA_EMPLOYER_CASH_BALANCE":
      return { ...state, hsaEmployerCashBalance: action.balance };
    case "SET_HSA_EMPLOYER_CASH_PER_CHECK":
      return { ...state, hsaEmployerCashPerCheck: action.amount };
    case "SET_FUND_NEXT":
      return { ...state, fundNext: { ...state.fundNext, ...action.settings } };
    case "LOAD_STATE": {
      const loaded = { ...defaultState, ...action.state };
      loaded.payConfig = { ...defaultState.payConfig, ...action.state.payConfig };
      loaded.fundNext = { ...defaultState.fundNext, ...action.state.fundNext };
      loaded.transactions = loaded.transactions.filter((t) => t.category !== "Transfer");
      return loaded;
    }
    default:
      return state;
  }
}

type FinanceStore = FinanceState & {
  dispatch: (action: FinanceAction) => void;
  /** Bumped whenever admin settings finish loading (see FinanceBootstrap). The
   *  settings themselves live in the clientSettings.ts module singleton, not
   *  here — this field exists purely so components that read that singleton
   *  during render (via `financeSettings()`) have a real, subscribable value
   *  to key their memoization on, instead of relying on an ambient re-render. */
  settingsVersion: number;
};

export const useFinanceStore = create<FinanceStore>((set) => ({
  ...defaultState,
  settingsVersion: 0,
  dispatch: (action) => set((s) => financeReducer(s, action)),
}));

export function bumpSettingsVersion() {
  useFinanceStore.setState((s) => ({ settingsVersion: s.settingsVersion + 1 }));
}

// ── Persistence ─────────────────────────────────────────────────────────
// Runs outside React (subscribed once at module scope). Debounces a partial
// POST of only the top-level keys that actually changed — by reference, not
// deep-equality: the reducer above only returns new references for the
// slice(s) a given action touches, so an untouched key is always
// reference-identical to what was last saved. `transactions` is excluded and
// kept on the existing dedicated delta-sync endpoint.

const SAVE_DEBOUNCE_MS = 600;
const PERSISTED_KEYS = Object.keys(defaultState) as (keyof FinanceState)[];

let loaded = false;
let lastSaved: FinanceState = defaultState;
let lastSyncedTxns: Map<string, string> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saving = false;

function txnMap(txns: Transaction[]): Map<string, string> {
  return new Map(txns.map((t) => [t.id, JSON.stringify(t)]));
}

/** Call once the initial `finances/data` load succeeds. `rawTransactions` is
 *  the server response's transactions list BEFORE the LOAD_STATE reducer
 *  strips Transfer-category rows — seeding the sync baseline from it (not
 *  the post-filter store state) means the very first sync afterward derives
 *  deletes for those stripped rows, purging them server-side too. */
export function markLoaded(state: FinanceState, rawTransactions: Transaction[]) {
  loaded = true;
  lastSaved = state;
  lastSyncedTxns = txnMap(rawTransactions);
}

/** Call when there's no token or the initial load failed — unblocks saving
 *  (so a fresh session still persists) but leaves `lastSyncedTxns` unset, so
 *  transaction deletes are never derived from a baseline we don't trust. */
export function markLoadSkipped() {
  loaded = true;
}

/** True when no local edit is waiting to be (or being) saved — i.e. replacing
 *  the store with fresh server state can't drop unsaved changes. */
export function canReloadFromServer(): boolean {
  return loaded && !saveTimer && !saving;
}

function scheduleSave(state: FinanceState) {
  if (!loaded) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void flushSave(state);
  }, SAVE_DEBOUNCE_MS);
}

async function flushSave(state: FinanceState) {
  saveTimer = null;
  saving = true;
  try {
    await saveDirty(state);
  } finally {
    saving = false;
  }
}

async function saveDirty(state: FinanceState) {

  const dirty: Record<string, unknown> = {};
  for (const key of PERSISTED_KEYS) {
    if (key === "transactions") continue;
    if (state[key] !== lastSaved[key]) dirty[key] = state[key];
  }
  if (Object.keys(dirty).length > 0) {
    try {
      await healthRequest("finances/data", { method: "POST", body: JSON.stringify(dirty) });
      lastSaved = state;
    } catch {
      // server unreachable or unauthorized — ignore, auth guard handles redirect;
      // the same dirty keys are retried on the next change since lastSaved didn't move
    }
  }

  await syncTransactions(state.transactions);
}

/** Send only what changed since the last successful sync. */
async function syncTransactions(transactions: Transaction[]) {
  const last = lastSyncedTxns;
  if (!last) return; // initial load failed — never derive deletes from an empty baseline
  const current = txnMap(transactions);
  const upserts: Transaction[] = [];
  for (const [id, json] of current) {
    if (last.get(id) !== json) upserts.push(JSON.parse(json));
  }
  const deletes: string[] = [];
  for (const id of last.keys()) {
    if (!current.has(id)) deletes.push(id);
  }
  if (upserts.length === 0 && deletes.length === 0) return;
  try {
    await healthRequest("finances/transactions/sync", {
      method: "POST",
      body: JSON.stringify({ upserts, deletes }),
    });
    lastSyncedTxns = current;
  } catch {
    // keep the old baseline so the delta is retried on the next change
  }
}

useFinanceStore.subscribe((state) => {
  scheduleSave(state);
});
