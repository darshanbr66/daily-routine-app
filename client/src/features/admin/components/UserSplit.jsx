import { useParams } from "react-router-dom";

import { useUserView } from "../hooks/useUserContent";
import ListMessage from "./ListMessage";
import StatCard from "./StatCard";

/** Counts only: amounts, names and descriptions stay with the group. */
function UserSplit() {
  const { id } = useParams();
  const { data, isLoading, isError, refetch } = useUserView(id, "split");

  if (isLoading) return <ListMessage>Loading Split &amp; Settle...</ListMessage>;
  if (isError) {
    return (
      <ListMessage error onRetry={refetch}>
        Failed to load Split &amp; Settle.
      </ListMessage>
    );
  }

  return (
    <div className="space-y-5">
      <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-sm">
        Only counts are shown here. Groups, people, expenses and amounts are
        private to the members of each group.
        {!data.enabled && " Split & Settle is turned off at the moment."}
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard label="Active groups" value={data.activeGroups} note="Including one-to-one" />
        <StatCard label="Past groups" value={data.pastGroups} note="Left or removed from" />
        <StatCard label="Group expenses added" value={data.expensesAdded} note="Without deleted ones" />
        <StatCard
          label="Pending settlements"
          value={data.pendingSettlements}
          note="Paid by or to this user, waiting for confirmation"
        />
        <StatCard label="Personal expenses" value={data.personalExpenses} note="Without deleted ones" />
      </div>
    </div>
  );
}

export default UserSplit;
