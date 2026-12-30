import { Link } from "react-router-dom";

import AnnouncementTable from "../components/AnnouncementTable";
import ListMessage from "../components/ListMessage";
import Pagination from "../components/Pagination";
import SearchField from "../components/SearchField";
import SendingNotice from "../components/SendingNotice";
import { useAnnouncements } from "../hooks/useAnnouncements";
import { useListParams } from "../hooks/useListParams";
import { toQuery } from "../lib/listParams";

const DEFAULTS = { search: "", status: "all" };
const STATUSES = ["draft", "scheduled", "sending", "paused", "completed", "cancelled"];

function AnnouncementsPage() {
  const [params, change] = useListParams(DEFAULTS);
  const { data, isLoading, isError, isPlaceholderData, refetch } =
    useAnnouncements(toQuery(params));
  const isFiltered = params.search !== "" || params.status !== "all";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900">Announcements</h1>
          <p className="mt-2 text-slate-600">
            Product updates by email, for people who asked for them.
          </p>
        </div>
        <Link
          to="/dashboard/admin/announcements/new"
          className="rounded-lg bg-indigo-600 px-4 py-2 text-white transition hover:bg-indigo-700"
        >
          New announcement
        </Link>
      </div>

      <SendingNotice />

      <div className="flex flex-col gap-4 rounded-2xl border bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <SearchField
          label="Search announcements"
          value={params.search}
          onChange={(search) => change({ search })}
        />
        <select
          aria-label="Status"
          value={params.status}
          onChange={(event) => change({ status: event.target.value })}
          className="rounded-lg border border-slate-300 px-3 py-2 capitalize"
        >
          <option value="all">All Status</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <ListMessage>Loading announcements...</ListMessage>
      ) : isError ? (
        <ListMessage error onRetry={refetch}>
          Failed to load announcements.
        </ListMessage>
      ) : data.items.length === 0 ? (
        <ListMessage>
          {isFiltered ? "No announcements match." : "No announcements yet."}
        </ListMessage>
      ) : (
        <AnnouncementTable announcements={data.items} />
      )}
      <Pagination
        pagination={data?.pagination}
        disabled={isPlaceholderData}
        onPageChange={(page) => change({ page })}
      />
    </div>
  );
}

export default AnnouncementsPage;
