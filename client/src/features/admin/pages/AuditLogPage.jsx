import { Button } from "@/components/ui/button";

import AuditTable from "../components/AuditTable";
import ListMessage from "../components/ListMessage";
import Pagination from "../components/Pagination";
import { useAuditLog } from "../hooks/useAuditLog";
import { useListParams } from "../hooks/useListParams";
import { useUser } from "../hooks/useUser";
import { useUsers } from "../hooks/useUsers";
import { ACTION_NAMES } from "../lib/auditActions";
import { toQuery } from "../lib/listParams";

const DEFAULTS = { action: "all", actor: "all", user: "", from: "", to: "" };
const ADMINS = { role: "admin", sort: "name", limit: 100 };
const FIELD = "rounded-lg border border-slate-300 px-3 py-2";

/** The whole of the chosen days, where the administrator is. */
const dayStart = (date) => date && new Date(`${date}T00:00:00`).toISOString();
const dayEnd = (date) => date && new Date(`${date}T23:59:59.999`).toISOString();
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

function AuditLogPage() {
  const [params, change] = useListParams(DEFAULTS);
  const { data: admins } = useUsers(ADMINS);
  const { data: user } = useUser(params.user);
  const isListed = admins?.items.some(({ _id }) => _id === params.actor);
  const from = isDate(params.from) ? params.from : "";
  const to = isDate(params.to) ? params.to : "";
  const { data, isLoading, isError, isPlaceholderData, refetch } = useAuditLog(
    toQuery({ ...params, from: dayStart(from), to: dayEnd(to) })
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-slate-900">Audit Log</h1>
        <p className="mt-2 text-slate-600">
          What administrators changed or opened. Records can&apos;t be edited or
          deleted.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4 shadow-sm">
        <select
          aria-label="Action"
          value={params.action}
          onChange={(event) => change({ action: event.target.value })}
          className={`${FIELD} max-w-full`}
        >
          <option value="all">All Actions</option>
          {Object.entries(ACTION_NAMES).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Administrator"
          value={params.actor}
          onChange={(event) => change({ actor: event.target.value })}
          className={`${FIELD} max-w-full`}
        >
          <option value="all">All Administrators</option>
          {/* From a link, and no longer an administrator */}
          {params.actor !== "all" && !isListed && (
            <option value={params.actor}>Selected administrator</option>
          )}
          {admins?.items.map((admin) => (
            <option key={admin._id} value={admin._id}>
              {admin.firstName} {admin.lastName}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          From
          <input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(event) => change({ from: event.target.value })}
            className={FIELD}
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          To
          <input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(event) => change({ to: event.target.value })}
            className={FIELD}
          />
        </label>
      </div>

      {params.user && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <p>
            Only about{" "}
            <strong className="text-slate-900">
              {user ? `${user.firstName} ${user.lastName}` : "one user"}
            </strong>
          </p>
          <Button variant="outline" size="lg" onClick={() => change({ user: "" })}>
            Show everyone
          </Button>
        </div>
      )}

      {isLoading ? (
        <ListMessage>Loading the audit log...</ListMessage>
      ) : isError ? (
        <ListMessage error onRetry={refetch}>
          Failed to load the audit log.
        </ListMessage>
      ) : data.items.length === 0 ? (
        <ListMessage>No records found.</ListMessage>
      ) : (
        <AuditTable records={data.items} />
      )}
      <Pagination
        pagination={data?.pagination}
        disabled={isPlaceholderData}
        onPageChange={(page) => change({ page })}
      />
    </div>
  );
}

export default AuditLogPage;
