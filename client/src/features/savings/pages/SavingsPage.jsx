import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import ErrorState from "@/components/common/ErrorState";
import LoadingState from "@/components/common/LoadingState";

import AdditionalSheet from "../components/AdditionalSheet";
import AnotherDayDialog from "../components/AnotherDayDialog";
import ChallengeBar from "../components/ChallengeBar";
import ExtraSavingsSheet from "../components/ExtraSavingsSheet";
import OutstandingBar from "../components/OutstandingBar";
import OutstandingSheet from "../components/OutstandingSheet";
import ReminderBar from "../components/ReminderBar";
import ReminderSheet from "../components/ReminderSheet";
import SavingsChart from "../components/SavingsChart";
import SavingsHeader from "../components/SavingsHeader";
import SavingsHistorySheet from "../components/SavingsHistorySheet";
import StartDateSetup from "../components/StartDateSetup";
import { savingsKeys } from "../hooks/savingsKeys";
import { CurrencyContext } from "../hooks/useCurrency";
import { useExtraBalance } from "../hooks/useExtraSavings";
import { useReminderSettings } from "../hooks/useReminders";
import {
  useSavingsUserId,
  useSavingsYear,
  useSavingsYears,
} from "../hooks/useSavings";
import { useSetSavingsEntry } from "../hooks/useSetSavingsEntry";
import { OutdatedApiError } from "../lib/apiVersion";
import { clickDay } from "../lib/daySelection";
import { pickYear } from "../lib/yearState";

function SavingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // "history", "extra", "outstanding", "additional", "reminders" or null
  const [sheet, setSheet] = useState(null);
  // The day chosen when Extra Savings opens from an outstanding day
  const [extraDay, setExtraDay] = useState(null);
  // { year, day } while asking whether to save another day
  const [asking, setAsking] = useState(null);

  const range = useSavingsYears();
  const year = range.data
    ? pickYear(searchParams.get("year"), range.data)
    : null;
  const { data, isError, error, refetch } = useSavingsYear(year);
  const extra = useExtraBalance();
  const reminders = useReminderSettings();

  const askedEntry =
    asking?.year === year ? data?.entries[asking.day - 1] : null;

  const queryClient = useQueryClient();
  const userId = useSavingsUserId();
  const setEntry = useSetSavingsEntry();
  const handleToggle = useCallback(
    (day) => {
      // Read here, not from the render, so onToggle stays the same and only
      // the clicked cell renders again
      const current = queryClient.getQueryData(savingsKeys.year(userId, year));
      const { saved, savedDays } = clickDay(current, day);
      if (savedDays) setAsking({ year, day });
      else setEntry({ year, day, saved });
    },
    [queryClient, userId, setEntry, year]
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

  // The year in the address may not have a challenge with the new date
  const openDefaultYear = () => setSearchParams({});

  if (range.data.plan?.needsStartDate) {
    return <StartDateSetup range={range.data} onSaved={openDefaultYear} />;
  }

  return (
    <CurrencyContext value={range.data.currency}>
      <div className="@container">
        <SavingsHeader
          range={range.data}
          year={year}
          onYearChange={(value) => setSearchParams({ year: String(value) })}
          data={data}
          extraBalance={extra.data?.balance}
          onOpenExtra={() => openExtra(null)}
          onOpenHistory={() => setSheet("history")}
          onOpenPending={() => setSheet("outstanding")}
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
            {range.data.plan?.startDate && (
              <ChallengeBar
                range={range.data}
                entries={data.entries}
                onChanged={openDefaultYear}
              />
            )}
            <OutstandingBar
              summary={data.summary}
              onOpen={() => setSheet("outstanding")}
              onAddAmount={() => setSheet("additional")}
            />
            <div className="mt-4">
              <SavingsChart
                year={year}
                entries={data.entries}
                today={data.summary.today}
                onToggle={handleToggle}
              />
            </div>
            <AnotherDayDialog
              entry={askedEntry?.saved ? null : askedEntry}
              onYes={(day) => setEntry({ year, day, saved: true })}
              onClose={() => setAsking(null)}
            />
            <AdditionalSheet
              year={year}
              entries={data.entries}
              {...sheetProps("additional")}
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
            <ErrorState
              description={
                error instanceof OutdatedApiError ? error.message : undefined
              }
              onRetry={refetch}
            />
          </div>
        ) : (
          <LoadingState message={`Loading ${year}...`} />
        )}
      </div>
    </CurrencyContext>
  );
}

export default SavingsPage;
