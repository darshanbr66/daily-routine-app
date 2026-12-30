const extraRepository = require("../../repositories/savingsExtra.repository");
const savingsRepository = require("../../repositories/savings.repository");
const challenge = require("./challenge");
const { openAllocations } = require("./extraLedger");
const { entryView } = require("./views");

/** Additional transactions that haven't been reversed. */
const openAdditional = (events) => {
  const reversed = new Set(events.map((event) => String(event.reverses)));
  return events.filter(
    (event) =>
      event.action === "additional" && !reversed.has(String(event._id))
  );
};

/**
 * Days as the client gets them: entryView, plus `credits`, which says in
 * which month each part of the day's money counts:
 *   { type: "contribution" | "extra" | "additional", month, amount }
 *
 * Worked out from the stored times on every read, never stored. Undone
 * money is in no month: it leaves the one it was counted in.
 *
 * `days`: [{ details, entry }], one day or the whole challenge.
 */
const viewDays = async (userId, year, start, days) => {
  const id = challenge.challengeId(year, start);
  const day = days.length === 1 ? days[0].details.day : null;
  const [ledger, events] = await Promise.all([
    extraRepository.getDayTransactions(userId, id, day),
    savingsRepository.getAdditionalEvents(userId, id, day),
  ]);

  const parts = [
    ...openAllocations(ledger).map((record) => ["extra", record]),
    ...openAdditional(events).map((record) => ["additional", record]),
  ];
  const partsByDay = new Map();
  for (const part of parts) {
    const { day: partDay } = part[1];
    partsByDay.set(partDay, [...(partsByDay.get(partDay) ?? []), part]);
  }

  return days.map(({ details, entry }) => {
    const view = entryView(details, entry);
    const credit = (type, { amount, at }) => ({
      type,
      month: challenge.creditMonth(challenge.indiaDate(at), year, start),
      amount,
    });
    return {
      ...view,
      credits: [
        ...(view.contributionAmount > 0
          ? [
              credit("contribution", {
                amount: view.contributionAmount,
                at: view.savedAt,
              }),
            ]
          : []),
        ...(partsByDay.get(details.day) ?? []).map(([type, record]) =>
          credit(type, record)
        ),
      ],
    };
  });
};

const viewDay = async (userId, year, start, day, entry) => {
  const details = challenge.dayDetails(year, day, start);
  const [view] = await viewDays(userId, year, start, [{ details, entry }]);
  return view;
};

module.exports = { openAdditional, viewDays, viewDay };
