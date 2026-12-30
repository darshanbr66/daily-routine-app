import SavingsCell from "./SavingsCell";

/**
 * The yearly chart, in date order across each row. Columns follow the
 * width the chart really has (the sidebar can be open or collapsed):
 * 15 on desktop, fewer on tablets and phones. The text is smaller only
 * while 15 columns are narrow; on desktop the chart also uses part
 * of the page margin, so 15 columns fit from a 1280px window.
 */
function SavingsChart({ year, entries, today, onToggle }) {
  return (
    <div className="@container lg:-mx-6">
      <div
        role="group"
        aria-label={`Savings chart ${year}`}
        className="grid grid-cols-3 border-t border-l border-gray-300 bg-white text-sm @min-[20rem]:grid-cols-4 @min-[28rem]:grid-cols-5 @min-[38rem]:grid-cols-7 @min-[50rem]:grid-cols-10 @min-[61.5rem]:grid-cols-15 @min-[61.5rem]:text-xs @min-[77rem]:text-sm"
      >
        {entries.map((entry) => (
          <SavingsCell
            key={entry.day}
            entry={entry}
            isDue={entry.date <= today}
            onToggle={onToggle}
          />
        ))}
      </div>
    </div>
  );
}

export default SavingsChart;
