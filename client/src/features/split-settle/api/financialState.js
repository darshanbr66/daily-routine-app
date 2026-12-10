import { createFinancialState } from "../lib/balances";

/**
 * The one per-tab record of which groups must show no figures (R7, S6).
 * Fed by every Split & Settle API call (split.api.js); read by the hooks
 * in hooks/useSplitFinancials.js.
 */
export const financialState = createFinancialState();
