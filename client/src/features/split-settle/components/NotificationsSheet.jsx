import { useState } from "react";
import { Link } from "react-router-dom";
import dayjs from "dayjs";
import { FaBell } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import LoadingButton from "@/components/common/LoadingButton";

import { useMarkRead, useNotifications } from "../hooks/useSplitAccount";
import { formatMoney } from "../lib/money";

/**
 * Notification bell for Split & Settle (Phase 6.3). In-app notifications
 * are always on; amounts appear only when the server sends them (never
 * while a group's balances are being checked).
 */
function NotificationsSheet() {
  const [open, setOpen] = useState(false);
  const query = useNotifications();
  const markRead = useMarkRead();
  const pages = (query.data && query.data.pages) || [];
  const unread = pages.length > 0 ? pages[0].unreadCount : 0;
  const items = pages.flatMap((p) => p.items || []);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      >
        <FaBell aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-indigo-600 px-1 text-center text-xs font-semibold text-white" aria-hidden="true">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Notifications</SheetTitle>
            <SheetDescription>Payments to confirm, reminders and changes in your groups.</SheetDescription>
          </SheetHeader>
          <div className="space-y-3 px-4 pb-6">
            {unread > 0 && (
              <LoadingButton variant="secondary" className="min-h-11" loading={markRead.isPending} onClick={() => markRead.mutate({ all: true })}>
                Mark all as read
              </LoadingButton>
            )}
            {query.isLoading && <Skeleton className="h-32 w-full rounded-xl" />}
            {!query.isLoading && items.length === 0 && <p className="text-sm text-slate-500">You're all caught up.</p>}
            <ul className="divide-y divide-slate-100">
              {items.map((n) => (
                <li key={n.id} className={`py-2 ${n.read ? "" : "font-medium"}`}>
                  {n.groupId ? (
                    <Link
                      to={`/dashboard/split/groups/${n.groupId}?tab=${n.settlementId ? "balances" : "activity"}`}
                      className="block min-h-11 rounded-lg px-1 hover:bg-slate-50"
                      onClick={() => {
                        if (!n.read) markRead.mutate({ ids: [n.id] });
                        setOpen(false);
                      }}
                    >
                      <NotificationText n={n} />
                    </Link>
                  ) : (
                    <NotificationText n={n} />
                  )}
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <button type="button" className="min-h-11 text-sm font-medium text-indigo-600" onClick={() => query.fetchNextPage()}>
                Show older
              </button>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

function NotificationText({ n }) {
  return (
    <>
      <p className="text-sm text-slate-800">
        {!n.read && <span className="mr-1 inline-block h-2 w-2 rounded-full bg-indigo-600" aria-label="Unread" />}
        {n.text}
        {Number.isSafeInteger(n.amountMinor) && <span className="tabular-nums"> · {formatMoney(n.amountMinor, n.currency)}</span>}
      </p>
      <p className="text-xs text-slate-500">
        {n.groupName ? `${n.groupName} · ` : ""}
        {dayjs(n.createdAt).format("D MMM, HH:mm")}
      </p>
    </>
  );
}

export default NotificationsSheet;
