import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

import ConfirmAction from "../components/ConfirmAction";
import DeliveryTable from "../components/DeliveryTable";
import EmailPreview from "../components/EmailPreview";
import ListMessage from "../components/ListMessage";
import SendingNotice from "../components/SendingNotice";
import StatusBadge from "../components/StatusBadge";
import { useAnnouncement, useAnnouncementAction } from "../hooks/useAnnouncements";
import {
  actionsFor,
  DELIVERY_STATUSES,
  isLive,
  progressOf,
} from "../lib/announcementStatus";

const LIST = "/dashboard/admin/announcements";

const ACTIONS = {
  unschedule: {
    label: "Back to draft",
    title: "Make this a draft again?",
    description: "It won't be sent until you schedule it again.",
    done: "It is a draft again",
  },
  pause: {
    label: "Pause",
    title: "Pause this announcement?",
    description: "No more emails are sent until you resume it.",
    done: "Paused",
  },
  resume: {
    label: "Resume",
    title: "Resume this announcement?",
    description: "The remaining emails are sent. Nobody gets it twice.",
    done: "Resumed",
  },
  cancel: {
    label: "Cancel announcement",
    title: "Cancel this announcement for good?",
    description: "The remaining emails are never sent. Emails already sent can't be taken back.",
    done: "Cancelled",
    destructive: true,
  },
};

const formatTime = (value) => new Date(value).toLocaleString();

function Progress({ announcement }) {
  const { total, done, percent } = progressOf(announcement.progress);
  if (total === 0) return null;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-sm text-slate-600">
        <span id="progress-label">
          {done} of {total} finished
        </span>
        <span>{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby="progress-label"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 overflow-hidden rounded-full bg-slate-100"
      >
        <div className="h-full rounded-full bg-indigo-600" style={{ width: `${percent}%` }} />
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {DELIVERY_STATUSES.filter((status) => announcement.progress[status]).map((status) => (
          <div key={status} className="flex gap-1">
            <dt className="text-slate-500 capitalize">{status}</dt>
            <dd className="font-semibold text-slate-900">{announcement.progress[status]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function AnnouncementDetailsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [showEmail, setShowEmail] = useState(false);
  const { data: announcement, isLoading, isError, refetch } = useAnnouncement(id);
  const action = useAnnouncementAction();

  if (isLoading) return <ListMessage>Loading the announcement...</ListMessage>;
  if (isError) {
    return (
      <ListMessage error onRetry={refetch}>
        Failed to load this announcement.
      </ListMessage>
    );
  }
  if (announcement.status === "draft") {
    return <Navigate to={`${LIST}/${id}/edit`} replace />;
  }

  const isWaiting =
    announcement.status === "sending" &&
    announcement.waitingUntil &&
    new Date(announcement.waitingUntil) > new Date();

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={() => navigate(LIST)}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        Back to Announcements
      </button>

      <SendingNotice />

      <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 text-2xl font-bold break-words text-slate-900">
            {announcement.subject}
          </h1>
          <StatusBadge value={announcement.status} />
        </div>
        <p className="text-sm text-slate-600">
          {announcement.startedAt
            ? `Started ${formatTime(announcement.startedAt)}`
            : `Scheduled for ${formatTime(announcement.scheduledAt)}`}
          {announcement.completedAt && `, finished ${formatTime(announcement.completedAt)}`}
        </p>
        {announcement.pauseReason && (
          <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            Paused automatically: {announcement.pauseReason}
          </p>
        )}
        {isWaiting && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            Today&apos;s email limit is used up. Sending continues after{" "}
            {formatTime(announcement.waitingUntil)}.
          </p>
        )}
        <Progress announcement={announcement} />
        <div className="flex flex-wrap gap-2">
          {actionsFor(announcement).map((name) => {
            const { done, ...texts } = ACTIONS[name];
            return (
              <ConfirmAction
                key={name}
                {...texts}
                onConfirm={async () => {
                  await action.mutateAsync({ id, action: name });
                  toast.success(done);
                }}
              />
            );
          })}
          <Button
            size="lg"
            variant="outline"
            aria-expanded={showEmail}
            onClick={() => setShowEmail(!showEmail)}
          >
            {showEmail ? "Hide email" : "Show email"}
          </Button>
        </div>
        {showEmail && <EmailPreview announcementId={id} />}
      </section>

      <DeliveryTable announcementId={id} live={isLive(announcement)} />
    </div>
  );
}

export default AnnouncementDetailsPage;
