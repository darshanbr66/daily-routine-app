import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";

import ErrorState from "@/components/common/ErrorState";
import LoadingState from "@/components/common/LoadingState";

import ExtraSavingsSheet from "../components/ExtraSavingsSheet";
import OutstandingBar from "../components/OutstandingBar";
import OutstandingSheet from "../components/OutstandingSheet";
import ReminderBar from "../components/ReminderBar";
import ReminderSheet from "../components/ReminderSheet";
import SavedDayDialog from "../components/SavedDayDialog";
import SavingsChart from "../components/SavingsChart";
import SavingsHeader from "../components/SavingsHeader";
import SavingsHistorySheet from "../components/SavingsHistorySheet";
import { useExtraBalance } from "../hooks/useExtraSavings";
import { useReminderSettings } from "../hooks/useReminders";
import { useSavingsYear, useSavingsYears } from "../hooks/useSavings";
import { useSetSavingsEntry } from "../hooks/useSetSavingsEntry";
import { answerYes, clickDay, dialogEntry } from "../lib/savedDayDialog";
import { pickYear } from "../lib/yearState";

function SavingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // "history", "extra", "outstanding", "reminders" or null
  const [sheet, setSheet] = useState(null);
  // The day chosen when Extra Savings opens from an outstanding day
  const [extraDay, setExtraDay] = useState(null);
  // A saved day that was clicked, see lib/savedDayDialog
  const [savedDay, setSavedDay] = useState(null);

  const range = useSavingsYears();
  const year = range.data
    ? pickYear(searchParams.get("year"), range.data)
    : null;
  const { data, isError, refetch } = useSavingsYear(year);
  const extra = useExtraBalance();
  const reminders = useReminderSettings();

  const setEntry = useSetSavingsEntry();
  const handleToggle = useCallback(
    // Unticking is only a request to: the day changes in the dialog
    (day, ticked) => {
      const { save, dialog } = clickDay(year, day, !ticked);
      setSavedDay(dialog);
      if (save) setEntry({ year, day: save, saved: true });
    },
    [setEntry, year]
  );

  const openExtra = (day) => {
    setExtraDay(day);
    setSheet("extra");
  };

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
        onOpenExtra={() => openExtra(null)}
        onOpenHistory={() => setSheet("history")}
      />

      {reminders.data && (
        <>
          <ReminderBar
            settings={reminders.data}
            onOpen={() => setSheet("reminders")}
          />
          <ReminderSheet
            settings={reminders.data}
            range={range.data}
            {...sheetProps("reminders")}
          />
        </>
      )}

      {data ? (
        <>
          <OutstandingBar
            summary={data.summary}
            onOpen={() => setSheet("outstanding")}
          />
          <div className="mt-4">
            <SavingsChart
              year={year}
              entries={data.entries}
              today={data.summary.today}
              onToggle={handleToggle}
            />
          </div>
          <SavedDayDialog
            year={year}
            entry={dialogEntry(savedDay, data)}
            step={savedDay?.step}
            onYes={() => setSavedDay(answerYes)}
            onClose={() => setSavedDay(null)}
            onUnsave={(day) => {
              setSavedDay(null);
              setEntry({ year, day, saved: false });
            }}
          />
          <OutstandingSheet
            data={data}
            onUseExtra={openExtra}
            {...sheetProps("outstanding")}
          />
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
              initialDay={extraDay}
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
