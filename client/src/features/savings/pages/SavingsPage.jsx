import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";

import ErrorState from "@/components/common/ErrorState";
import LoadingState from "@/components/common/LoadingState";

import ExtraSavingsSheet from "../components/ExtraSavingsSheet";
import SavingsChart from "../components/SavingsChart";
import SavingsHeader from "../components/SavingsHeader";
import SavingsHistorySheet from "../components/SavingsHistorySheet";
import { useExtraBalance } from "../hooks/useExtraSavings";
import { useSavingsYear, useSavingsYears } from "../hooks/useSavings";
import { useSetSavingsEntry } from "../hooks/useSetSavingsEntry";
import { pickYear } from "../lib/yearState";

function SavingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // "history", "extra" or null
  const [sheet, setSheet] = useState(null);

  const range = useSavingsYears();
  const year = range.data
    ? pickYear(searchParams.get("year"), range.data)
    : null;
  const { data, isError, refetch } = useSavingsYear(year);
  const extra = useExtraBalance();

  const setEntry = useSetSavingsEntry();
  const handleToggle = useCallback(
    (day, saved) => setEntry({ year, day, saved }),
    [setEntry, year]
  );

  const sheetProps = (name) => ({
    open: sheet === name,
    onOpenChange: (open) => setSheet(open ? name : null),
  });

  if (!range.data) {
    return range.isError ? (
      <ErrorState onRetry={range.refetch} />
    ) : (
      <LoadingState message="Loading savings..." />
    );
  }

  return (
    <div className="@container">
      <SavingsHeader
        range={range.data}
        year={year}
        onYearChange={(value) => setSearchParams({ year: String(value) })}
        data={data}
        extraBalance={extra.data?.balance}
        onOpenExtra={() => setSheet("extra")}
        onOpenHistory={() => setSheet("history")}
      />

      {data ? (
        <>
          <div className="mt-4">
            <SavingsChart
              year={year}
              entries={data.entries}
              onToggle={handleToggle}
            />
          </div>
          <SavingsHistorySheet
            key={`history-${year}`}
            year={year}
            entries={data.entries}
            {...sheetProps("history")}
          />
          {extra.data && (
            <ExtraSavingsSheet
              key={`extra-${year}`}
              year={year}
              entries={data.entries}
              balance={extra.data.balance}
              {...sheetProps("extra")}
            />
          )}
        </>
      ) : isError ? (
        <div className="mt-4">
          <ErrorState onRetry={refetch} />
        </div>
      ) : (
        <LoadingState message={`Loading ${year}...`} />
      )}
    </div>
  );
}

export default SavingsPage;
