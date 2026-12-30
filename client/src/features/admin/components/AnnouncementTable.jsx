import { Link } from "react-router-dom";

import { progressOf } from "../lib/announcementStatus";
import StatusBadge from "./StatusBadge";

const HEADINGS = ["Subject", "Status", "Scheduled for", "Progress"];

const linkTo = ({ _id, status }) =>
  `/dashboard/admin/announcements/${_id}${status === "draft" ? "/edit" : ""}`;

function AnnouncementTable({ announcements }) {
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
              <th scope="col" className="px-6 py-4 text-center text-sm font-semibold text-slate-700">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {announcements.map((announcement) => {
              const { total, done } = progressOf(announcement.progress);
              return (
                <tr key={announcement._id} className="hover:bg-slate-50">
                  <td className="min-w-48 px-6 py-4 font-medium break-words text-slate-900">
                    {announcement.subject || "Untitled"}
                  </td>
                  <td className="px-6 py-4">
                    <StatusBadge value={announcement.status} />
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                    {announcement.scheduledAt
                      ? new Date(announcement.scheduledAt).toLocaleString()
                      : "-"}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                    {total > 0 ? `${done} of ${total}` : "-"}
                  </td>
                  <td className="px-6 py-4 text-center">
                    <Link
                      to={linkTo(announcement)}
                      className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700"
                    >
                      {announcement.status === "draft" ? "Edit" : "View"}
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default AnnouncementTable;
