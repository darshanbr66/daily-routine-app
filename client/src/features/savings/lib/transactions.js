import { formatChartDate } from "./format.js";

const place = (name, date) =>
  ({
    extra_savings: "Extra Savings",
    day: date && formatChartDate(date),
  })[name];

/** An Extra Savings ledger line: where the money came from and went. */
export const describeTransfer = ({ source, destination, date }) => {
  if (source === "outside") return "New money to Extra Savings";
  if (destination === "outside") return "Deposit reversed from Extra Savings";
  return `From ${place(source, date)} to ${place(destination, date)}`;
};

/** One of the transactions a day is made of. */
export const describeDayTransaction = ({ type }) =>
  ({
    contribution: "Daily target",
    allocation: "Daily target, from Extra Savings",
    additional: "Additional amount",
  })[type];

/** A record of the year's history. */
export const describeEvent = ({ action }) =>
  ({
    saved: "Saved",
    unsaved: "Unsaved",
    additional: "Additional",
    additional_reversed: "Reversed additional",
  })[action];
