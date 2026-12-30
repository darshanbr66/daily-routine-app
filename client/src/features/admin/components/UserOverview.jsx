import { useUserView } from "../hooks/useUserContent";
import { overviewTiles } from "../lib/userActivity";
import { tabLink } from "../lib/userTabs";
import ListMessage from "./ListMessage";
import StatCard from "./StatCard";

/** How much the user has in each module, linked to its tab. */
function UserOverview({ userId }) {
  const { data, isLoading, isError, refetch } = useUserView(userId, "overview");

  return (
    <section aria-labelledby="activity-heading" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="activity-heading" className="text-lg font-semibold text-slate-900">
          Activity
        </h2>
        {data && (
          <p className="text-sm text-slate-500">
            {data.lastActiveAt
              ? `Last active around ${new Date(data.lastActiveAt).toLocaleString()}`
              : "No sign-ins recorded"}
          </p>
        )}
      </div>
      {isLoading && <ListMessage>Loading activity...</ListMessage>}
      {isError && (
        <ListMessage error onRetry={refetch}>
          Failed to load activity.
        </ListMessage>
      )}
      {data && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {overviewTiles(data).map(([tab, value, note]) => (
            <StatCard key={tab} label={tab} value={value} note={note} to={tabLink(tab)} />
          ))}
        </div>
      )}
    </section>
  );
}

export default UserOverview;
