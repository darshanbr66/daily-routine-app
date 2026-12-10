import { Link } from "react-router-dom";
import { FaCog } from "react-icons/fa";

import PageHeader from "@/components/common/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

import { useDeletionCheck, usePreferences, useUpdatePreferences } from "../hooks/useSplitAccount";
import { errorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";

const ACTION_LABELS = Object.freeze({
  record_payment: "Record a payment",
  forgive: "Forgive the balance",
  request_waiver: "Ask to forgive",
  confirm: "Confirm",
  reject: "Reject",
  cancel: "Cancel",
  remind: "Remind",
  transfer_ownership: "Make someone else the owner",
  archive_group: "Archive the group",
});

/**
 * Settings → Split & Settle (Phase 6.3/6.4; UI/UX §3.7b). Email opt-ins
 * (off by default, C14; in-app notifications are always on), the
 * dashboard card (Phase 7), and "Before you delete your account": the
 * deletion blockers with what resolves each. There is no way to delete
 * around them (F3). The existing profile and security pages are unchanged.
 */
function SplitSettingsPage() {
  const prefs = usePreferences();
  const update = useUpdatePreferences();
  const check = useDeletionCheck();

  const toggle = (path, value) => {
    const [section, key] = path.split(".");
    update.mutate({ [section]: { [key]: value } });
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 pb-24">
      <PageHeader title="Split & Settle settings" description="Emails, the dashboard card, and your account." icon={FaCog} />
      <Link to="/dashboard/split" className="inline-flex min-h-11 items-center text-sm font-medium text-indigo-600">
        ← Back to Split & Settle
      </Link>

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-settings-email">
        <h2 id="split-settings-email" className="font-semibold text-slate-900">
          Email notifications
        </h2>
        <p className="text-xs text-slate-500">In-app notifications are always on. Emails are off unless you turn them on, and never include amounts.</p>
        {prefs.isLoading ? (
          <Skeleton className="mt-3 h-20 w-full rounded-xl" />
        ) : prefs.isError ? (
          <p className="mt-3 text-sm text-slate-700">{errorMessage(prefs.error)}</p>
        ) : (
          <div className="mt-3 space-y-1">
            <Toggle
              id="pref-confirmations"
              label="Email me when someone records a payment I need to confirm"
              checked={prefs.data.email.settlementConfirmations}
              disabled={update.isPending}
              onChange={(v) => toggle("email.settlementConfirmations", v)}
            />
            <Toggle id="pref-reminders" label="Email me reminders about payments waiting for me" checked={prefs.data.email.reminders} disabled={update.isPending} onChange={(v) => toggle("email.reminders", v)} />
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-settings-card">
        <h2 id="split-settings-card" className="font-semibold text-slate-900">
          Dashboard card
        </h2>
        {prefs.data && (
          <div className="mt-3 space-y-1">
            <Toggle id="pref-card" label="Show the Split & Settle card on my dashboard" checked={prefs.data.dashboardCard.visible} disabled={update.isPending} onChange={(v) => toggle("dashboardCard.visible", v)} />
            <Toggle id="pref-mask" label="Hide amounts on the card until I tap it" checked={prefs.data.dashboardCard.maskAmounts} disabled={update.isPending} onChange={(v) => toggle("dashboardCard.maskAmounts", v)} />
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="split-settings-delete">
        <h2 id="split-settings-delete" className="font-semibold text-slate-900">
          Before you delete your account
        </h2>
        <p className="text-xs text-slate-500">Your groups keep their history. These must be resolved first so nobody is left with an unsettled balance.</p>
        {check.isLoading && <Skeleton className="mt-3 h-20 w-full rounded-xl" />}
        {check.isError && <p className="mt-3 text-sm text-slate-700">{errorMessage(check.error)}</p>}
        {check.data && check.data.canDelete && <p className="mt-3 text-sm text-emerald-700">Nothing in Split & Settle blocks deleting your account.</p>}
        {check.data && !check.data.canDelete && (
          <ul className="mt-3 space-y-2">
            {check.data.blockers.map((b, i) => (
              <li key={`${b.type}-${b.groupId}-${b.settlementId || i}`} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
                <p className="font-medium">
                  {b.groupName}
                  {b.type === "balance" && Number.isSafeInteger(b.balanceMinor) && (
                    <span className="ml-1 tabular-nums">· {b.balanceMinor < 0 ? `you owe ${formatMoney(-b.balanceMinor, b.currency)}` : `you are owed ${formatMoney(b.balanceMinor, b.currency)}`}</span>
                  )}
                </p>
                <p>{b.explanation}</p>
                {b.actions.length > 0 && <p className="mt-1 text-xs text-amber-900">What you can do: {b.actions.map((a) => ACTION_LABELS[a] || a).join(" · ")}</p>}
                <Link to={`/dashboard/split/groups/${b.groupId}?tab=${b.type === "group_owner" ? "members" : "balances"}`} className="mt-1 inline-flex min-h-11 items-center font-semibold text-indigo-700 underline">
                  Open group
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Toggle({ id, label, checked, disabled, onChange }) {
  return (
    <label htmlFor={id} className="flex min-h-11 items-center justify-between gap-3 text-sm text-slate-800">
      <span>{label}</span>
      <input id={id} type="checkbox" role="switch" className="h-5 w-5 shrink-0 accent-indigo-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export default SplitSettingsPage;
