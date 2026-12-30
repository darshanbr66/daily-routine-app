import { useParams } from "react-router-dom";

import { formatMoney } from "@/features/savings/lib/currency";
import { formatLongDate } from "@/features/savings/lib/format";
import { formatTime } from "@/features/savings/lib/reminders";

import { useUserView } from "../hooks/useUserContent";
import { useUserSavingsHistory } from "../hooks/useUserSavingsHistory";
import ListMessage from "./ListMessage";
import SavingsHistoryTable from "./SavingsHistoryTable";
import StatCard from "./StatCard";
import StatusBadge from "./StatusBadge";
import UserContentTab from "./UserContentTab";

const DEFAULTS = { type: "challenge", year: "all" };
const day = (date) => formatLongDate(date, true);

function describeDates({ isStarted, startDate, endDate }) {
  if (!isStarted) return "Not started: no start date chosen yet";
  if (!startDate) return "From 1 January";
  return `${day(startDate)} to ${day(endDate)}`;
}

function describeReminder({ enabled, time, year, pausedUntil }) {
  if (!enabled) return "Off";
  const parts = [`On, at ${formatTime(time)} (India)`];
  if (year) parts.push(`only in ${year}`);
  if (pausedUntil) parts.push(`paused until ${day(pausedUntil)}`);
  return parts.join(", ");
}

function Details({ savings }) {
  const { reminder } = savings;
  const rows = [
    ["Challenge", describeDates(savings)],
    ["Start date", savings.isLocked ? "Fixed since the first saving" : "Can still be changed"],
    ["Currency", savings.currency],
    ["Email reminder", describeReminder(reminder)],
  ];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-900">Settings</h2>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-500">{label}</dt>
            <dd className="mt-1 font-medium text-slate-900">{value}</dd>
          </div>
        ))}
        {reminder.last && (
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Latest reminder</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2 font-medium text-slate-900">
              For {day(reminder.last.date)}
              <StatusBadge value={reminder.last.status} />
              {reminder.last.error && (
                <span className="min-w-0 font-normal break-words text-slate-600">
                  {reminder.last.error}
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function YearSummary({ year, money }) {
  return (
    <section aria-label={`Savings ${year.year}`} className="space-y-4">
      <h2 className="text-lg font-semibold text-slate-900">{year.year}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Saved"
          value={money(year.savedAmount)}
          note={`${year.percentage}% of ${money(year.targetAmount)}`}
        />
        <StatCard label="Days saved" value={year.savedDays} note={`of ${year.totalDays}`} />
        <StatCard
          label="Outstanding"
          value={money(year.outstandingAmount)}
          note={`${year.outstandingDays} pending ${year.outstandingDays === 1 ? "day" : "days"} up to today`}
        />
        <StatCard
          label="Additional"
          value={money(year.additionalAmount)}
          note="On top of the daily targets"
        />
      </div>
    </section>
  );
}

function UserSavings() {
  const { id } = useParams();
  const { data: savings, isLoading, isError, refetch } = useUserView(id, "savings");

  if (isLoading) return <ListMessage>Loading savings...</ListMessage>;
  if (isError) {
    return (
      <ListMessage error onRetry={refetch}>
        Failed to load savings.
      </ListMessage>
    );
  }

  const money = (amount) => formatMoney(amount, savings.currency);
  const filters = [
    {
      name: "type",
      label: "History",
      options: [
        ["challenge", "Daily savings"],
        ["extra", "Extra Savings"],
      ],
    },
    {
      name: "year",
      label: "Year",
      // Extra Savings is one balance for all years
      isShown: ({ type }) => type === "challenge",
      options: [
        ["all", "All Years"],
        ...savings.years.map(({ year }) => [String(year), String(year)]),
      ],
    },
  ];

  return (
    <div className="space-y-6">
      <Details savings={savings} />
      {savings.years.map((year) => (
        <YearSummary key={year.year} year={year} money={money} />
      ))}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Extra Savings balance"
          value={money(savings.extraBalance)}
          note="Not yet used for a day"
        />
      </div>
      <h2 className="text-lg font-semibold text-slate-900">History</h2>
      <UserContentTab
        name="savings records"
        useContent={useUserSavingsHistory}
        defaults={DEFAULTS}
        filters={filters}
      >
        {({ items }, { type }) => (
          <SavingsHistoryTable
            records={items}
            currency={savings.currency}
            isExtra={type === "extra"}
          />
        )}
      </UserContentTab>
    </div>
  );
}

export default UserSavings;
