import { useState } from "react";

import { useDeliveries } from "../hooks/useAnnouncements";
import { DELIVERY_STATUSES } from "../lib/announcementStatus";
import { toQuery } from "../lib/listParams";
import ListMessage from "./ListMessage";
import Pagination from "./Pagination";
import StatusBadge from "./StatusBadge";

const HEADINGS = ["Recipient", "Status", "Sent", "Details"];

const details = ({ error, complainedAt, deliveredAt, nextAttemptAt }) =>
  [
    complainedAt && "Marked as spam",
    deliveredAt && !complainedAt && "Delivered",
    nextAttemptAt && `Next try ${new Date(nextAttemptAt).toLocaleString()}`,
    error,
  ]
    .filter(Boolean)
    .join(". ");

function DeliveryTable({ announcementId, live }) {
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, isPlaceholderData, refetch } = useDeliveries(
    announcementId,
    toQuery({ status, page }),
    live
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-900">Recipients</h2>
        <select
          aria-label="Delivery status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 capitalize"
        >
          <option value="all">All Status</option>
          {DELIVERY_STATUSES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <ListMessage>Loading recipients...</ListMessage>
      ) : isError ? (
        <ListMessage error onRetry={refetch}>
          Failed to load recipients.
        </ListMessage>
      ) : data.items.length === 0 ? (
        <ListMessage>
          {status === "all" ? "Recipients appear here once sending starts." : "None with this status."}
        </ListMessage>
      ) : (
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
                {data.items.map((delivery) => (
                  <tr key={delivery.id}>
                    <td className="px-6 py-4">
                      <p className="font-medium text-slate-900">
                        {delivery.user?.name ?? "Deleted account"}
                      </p>
                      <p>{delivery.user?.email}</p>
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge value={delivery.status} />
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {delivery.sentAt ? new Date(delivery.sentAt).toLocaleString() : "-"}
                    </td>
                    <td className="min-w-48 px-6 py-4 break-words">{details(delivery)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Pagination
        pagination={data?.pagination}
        disabled={isPlaceholderData}
        onPageChange={setPage}
      />
    </section>
  );
}

export default DeliveryTable;
