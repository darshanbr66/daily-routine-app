import { useMoney } from "../hooks/useCurrency";


/**
 * Every supported year; in the list, years with savings show the saved
 * amount. The chosen year's amount is in the summary beside it.
 */
function YearSelect({ range, year, onChange }) {
  const money = useMoney();
  const savedByYear = new Map(
    range.years.map((item) => [item.year, item.savedAmount])
  );
  const years = Array.from(
    { length: range.maxYear - range.minYear + 1 },
    (_, index) => range.minYear + index
  );

  return (
    <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
      <span className="@max-[24rem]:sr-only">Year</span>
      <select
        value={year}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-9 w-20 rounded-lg border border-border bg-background px-2.5 text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {years.map((value) => (
          <option key={value} value={value}>
            {savedByYear.has(value) && value !== year
              ? `${value} (${money(savedByYear.get(value))} saved)`
              : value}
          </option>
        ))}
      </select>
    </label>
  );
}

export default YearSelect;
