import { Link } from "react-router-dom";

import { ACTION_NAMES } from "../lib/auditActions";

const HEADINGS = ["When", "Administrator", "Action", "Concerning", "Details"];

function Subject({ record }) {
  if (record.user) {
    return (
      <Link
        to={`/dashboard/admin/users/${record.user.id}`}
        className="text-indigo-600 hover:underline"
      >
        {record.user.name}
      </Link>
    );
  }
  return record.targetName || "Untitled announcement";
}

const details = ({ before, after, reason }) =>
  [before && after ? `${before} → ${after}` : after, reason]
    .filter(Boolean)
    .join(". ");

function AuditTable({ records }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200">
          <thead className="bg-slate-50">
            <tr>
              {HEADINGS.map((heading) => (
                <th
                  key={heading}
                  scope="col"
                  className="px-6 py-4 text-left text-sm font-semibold text-slate-700"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm text-slate-600">
            {records.map((record) => (
              <tr key={record.id} className="hover:bg-slate-50">
                <td className="px-6 py-4 whitespace-nowrap">
                  {new Date(record.createdAt).toLocaleString()}
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  {record.actor?.name ?? "Deleted account"}
                </td>
                <td className="px-6 py-4 font-medium whitespace-nowrap text-slate-900">
                  {ACTION_NAMES[record.action] ?? record.action}
                </td>
                <td className="px-6 py-4">
                  <Subject record={record} />
                </td>
                <td className="min-w-48 px-6 py-4 break-words">
                  {details(record)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default AuditTable;
