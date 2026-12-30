import { formatMoney } from "@/features/savings/lib/currency";
import { formatLongDate } from "@/features/savings/lib/format";

import { describeSavingsRecord } from "../lib/userActivity";

function SavingsHistoryTable({ records, currency, isExtra }) {
  const headings = ["When", "Action", "For day", "Amount", isExtra ? "Balance after" : "From Extra Savings"];
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <thead className="bg-slate-50">
            <tr>
              {headings.map((heading, index) => (
                <th
                  key={heading}
                  scope="col"
                  className={`px-6 py-4 text-sm font-semibold text-slate-700 ${index > 2 ? "text-right" : "text-left"}`}
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm whitespace-nowrap text-slate-600">
            {records.map((record) => (
              <tr key={record.id}>
                <td className="px-6 py-4">{new Date(record.at).toLocaleString()}</td>
                <td className="px-6 py-4 font-medium text-slate-900">
                  {describeSavingsRecord(record)}
                  {record.reversed && (
                    <span className="font-normal text-slate-500"> (reversed)</span>
                  )}
                </td>
                <td className="px-6 py-4">
                  {record.day ? `Day ${record.day}, ${formatLongDate(record.date, true)}` : "-"}
                </td>
                <td className="px-6 py-4 text-right font-medium text-slate-900">
                  {formatMoney(record.amount, currency)}
                </td>
                <td className="px-6 py-4 text-right">
                  {isExtra
                    ? formatMoney(record.balanceAfter, currency)
                    : record.extraAmount
                      ? formatMoney(record.extraAmount, currency)
                      : "-"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default SavingsHistoryTable;
