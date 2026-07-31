function UsersSkeleton() {
  return (
    <div className="space-y-6">
      {/* Header */}

      <div className="space-y-2">
        <div className="h-8 w-64 animate-pulse rounded bg-slate-200" />

        <div className="h-4 w-96 animate-pulse rounded bg-slate-200" />
      </div>

      {/* Table */}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="border-b border-slate-200">
              <tr>
                {[...Array(6)].map((_, index) => (
                  <th
                    key={index}
                    className="px-6 py-4"
                  >
                    <div className="h-4 w-20 animate-pulse rounded bg-slate-200" />
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {[...Array(6)].map((_, row) => (
                <tr
                  key={row}
                  className="border-b border-slate-100"
                >
                  {[...Array(6)].map((_, column) => (
                    <td
                      key={column}
                      className="px-6 py-5"
                    >
                      <div className="h-4 w-full animate-pulse rounded bg-slate-200" />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default UsersSkeleton;