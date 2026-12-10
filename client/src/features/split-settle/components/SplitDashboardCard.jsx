import { Component, useState } from "react";
import { Link } from "react-router-dom";
import { FaEye, FaWallet } from "react-icons/fa";

import { useDashboardSummary } from "../hooks/useSplitOverview";
import { isSplitSettleEnabled } from "../lib/flags";
import { formatMoney } from "../lib/money";
import { checkingText } from "../lib/overviewView";

/**
 * Compact Split & Settle card on the main dashboard (Phase 7.3; C4).
 * Loads on its own and renders nothing on any error, so the dashboard
 * never breaks because of it. Respects the user's preferences: hidden →
 * nothing; masked → amounts hidden until tapped (a shoulder-surfing
 * control, not access control).
 */
function Card() {
  const { data, isLoading, isError } = useDashboardSummary();
  const [revealed, setRevealed] = useState(false);
  if (isError || (data && !data.visible)) return null;
  if (isLoading || !data) return <div className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white" aria-hidden="true" />;
  const hide = data.masked && !revealed;
  const money = (minor) => (hide ? "••••" : formatMoney(minor, data.currency));
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5" aria-labelledby="split-card-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="split-card-title" className="flex items-center gap-2 font-semibold text-slate-900">
          <FaWallet className="text-indigo-600" aria-hidden="true" /> Expenses
        </h2>
        {hide && (
          <button type="button" onClick={() => setRevealed(true)} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm text-indigo-600 hover:bg-indigo-50">
            <FaEye aria-hidden="true" /> Show amounts
          </button>
        )}
      </div>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-slate-500">You owe</dt>
          <dd className="font-semibold tabular-nums text-amber-700">{money(data.youOweMinor)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">You're owed</dt>
          <dd className="font-semibold tabular-nums text-emerald-700">{money(data.youAreOwedMinor)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">This month</dt>
          <dd className="font-semibold tabular-nums text-slate-900">{money(data.thisMonthMyShareMinor)}</dd>
        </div>
      </dl>
      {data.pendingConfirmations > 0 && <p className="mt-2 text-sm text-indigo-700">{data.pendingConfirmations} waiting for you to confirm</p>}
      {checkingText(data.groupsBeingChecked) && <p className="mt-1 text-xs italic text-slate-500">{checkingText(data.groupsBeingChecked)}</p>}
      <Link to="/dashboard/split" className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-indigo-600">
        Open Split & Settle →
      </Link>
    </section>
  );
}

class CardBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error("[split] dashboard card failed:", error && error.message);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function SplitDashboardCard() {
  if (!isSplitSettleEnabled()) return null;
  return (
    <CardBoundary>
      <Card />
    </CardBoundary>
  );
}

export default SplitDashboardCard;
