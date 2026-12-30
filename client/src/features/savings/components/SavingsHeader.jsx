import { useRef } from "react";

import { Button } from "@/components/ui/button";

import { useMoney } from "../hooks/useCurrency";
import MonthNav from "./MonthNav";
import PendingDays from "./PendingDays";
import SavingsSummary from "./SavingsSummary";
import YearSelect from "./YearSelect";

/**
 * The page's one header, sticky under the app's navbar: year, summary,
 * Extra Savings and History on a single line, with the pending days and
 * the months below.
 *
 * Without room for one line, the summary moves under the controls. The
 * smaller sticky offset then lets the controls slide behind the navbar
 * while scrolling, so the summary stays and phones keep their space.
 * Widths are measured on the page (@container in SavingsPage).
 */
function SavingsHeader({
  range,
  year,
  onYearChange,
  data,
  extraBalance,
  onOpenExtra,
  onOpenHistory,
  onOpenPending,
}) {
  const money = useMoney();
  const headerRef = useRef(null);

  return (
    <section
      ref={headerRef}
      aria-label={`Savings ${year}`}
      className="sticky top-5 z-30 -mx-4 -mt-4 border-b border-slate-200 bg-white px-4 py-2 md:-mx-6 md:-mt-6 md:px-6 lg:-mx-8 lg:-mt-8 lg:px-8 @min-[52rem]:top-16"
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 @min-[52rem]:grid-cols-[auto_minmax(0,1fr)_auto_auto] @min-[52rem]:gap-x-3">
        <YearSelect range={range} year={year} onChange={onYearChange} />

        <div className="order-last col-span-full min-h-4 min-w-0 @min-[52rem]:order-none @min-[52rem]:col-span-1">
          {data && <SavingsSummary summary={data.summary} />}
        </div>

        <Button
          variant="outline"
          size="lg"
          className="max-w-full min-w-0 justify-self-end"
          disabled={!data || extraBalance === undefined}
          onClick={onOpenExtra}
        >
          <span className="truncate">
            Extra<span className="hidden sm:inline"> Savings</span>
            {extraBalance !== undefined && `: ${money(extraBalance)}`}
          </span>
        </Button>

        <Button
          variant="outline"
          size="lg"
          disabled={!data}
          onClick={onOpenHistory}
        >
          History
        </Button>
      </div>

      {data && <PendingDays data={data} onOpen={onOpenPending} />}

      {data && (
        <MonthNav
          key={data.entries[0].date}
          entries={data.entries}
          today={data.summary.today}
          headerRef={headerRef}
        />
      )}
    </section>
  );
}

export default SavingsHeader;
