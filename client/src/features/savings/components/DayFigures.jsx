import { useMoney } from "../hooks/useCurrency";


/** A day's fixed target and what it is made of, never mixed together. */
function DayFigures({ entry }) {
  const money = useMoney();
  const figures = [
    ["Target", entry.amount],
    ["Contributed", entry.contributionAmount],
    ["From Extra Savings", entry.extraAmount],
    ["Outstanding", entry.outstandingAmount],
    ...(entry.additionalAmount > 0
      ? [["Additional", entry.additionalAmount]]
      : []),
  ];

  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-slate-600">
      {figures.map(([name, amount]) => (
        <div key={name} className="flex justify-between gap-2">
          <dt>{name}</dt>
          <dd
            className={`font-medium whitespace-nowrap tabular-nums ${
              name === "Outstanding" && amount > 0
                ? "text-amber-700"
                : "text-slate-900"
            }`}
          >
            {money(amount)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default DayFigures;
