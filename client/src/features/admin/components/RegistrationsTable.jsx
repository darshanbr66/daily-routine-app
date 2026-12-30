const monthName = (month) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

function RegistrationsTable({ months }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <h2 className="px-6 py-4 text-lg font-semibold text-slate-900">
        Registrations by month
      </h2>
      <table className="min-w-full divide-y divide-slate-200 border-t border-slate-200">
        <thead className="bg-slate-50">
          <tr>
            <th scope="col" className="px-6 py-3 text-left text-sm font-semibold text-slate-700">
              Month
            </th>
            <th scope="col" className="px-6 py-3 text-right text-sm font-semibold text-slate-700">
              New users
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {months.map(({ month, count }, index) => (
            <tr key={month}>
              <td className="px-6 py-3 text-slate-600">
                {monthName(month)}
                {index === 0 && " (so far)"}
              </td>
              <td className="px-6 py-3 text-right font-medium text-slate-900">
                {count}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default RegistrationsTable;
