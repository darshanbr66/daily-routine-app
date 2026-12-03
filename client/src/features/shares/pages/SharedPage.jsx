import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Copy,
  Eye,
  Globe,
  Inbox,
  Loader2,
  Lock,
  Paperclip,
  Pencil,
  Send,
  Settings2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import EmptyState from "@/components/common/EmptyState";
import { noteSurfaceStyle } from "@/lib/noteColors";

import ShareNoteDialog from "../components/ShareNoteDialog";
import {
  buildShareLink,
  copyToClipboard,
  useReceivedShares,
  useSentShares,
} from "../hooks/useShares";

const TABS = [
  { key: "received", label: "Shared with me", icon: Inbox },
  { key: "sent", label: "Shared by me", icon: Send },
];

function AccessBadge({ access }) {
  const restricted = access === "restricted";
  const Icon = restricted ? Lock : Globe;

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--note-badge-bg)] text-[color:var(--note-badge-fg)] px-2 py-0.5 text-xs font-medium">
      <Icon className="h-3 w-3" />
      {restricted ? "Private" : "Anyone with link"}
    </span>
  );
}

function PermissionBadge({ permission }) {
  const canEdit = permission === "edit";
  const Icon = canEdit ? Pencil : Eye;

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--note-badge-bg)] text-[color:var(--note-badge-fg)] px-2 py-0.5 text-xs font-medium">
      <Icon className="h-3 w-3" />
      {canEdit ? "Can edit" : "View only"}
    </span>
  );
}

function ShareCard({ color, title, meta, badges, actions }) {
  return (
    <div
      className="flex min-h-[170px] flex-col rounded-xl border border-[color:var(--note-border)] p-4 shadow-sm"
      // Note colour as background; readable text colours on top of it
      style={noteSurfaceStyle(color)}
    >
      <h3 className="line-clamp-2 text-lg font-semibold text-[color:var(--note-fg)]">
        {title}
      </h3>

      <div className="mt-1 flex-1 space-y-0.5 text-sm text-[color:var(--note-body)]">
        {meta}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">{badges}</div>

      {/* Buttons have their own light backgrounds, so keep dark text */}
      <div className="mt-3 flex flex-wrap gap-2 border-t border-[color:var(--note-border)] pt-3 text-slate-900">
        {actions}
      </div>
    </div>
  );
}

function Grid({ children }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {children}
    </div>
  );
}

function ReceivedList() {
  const { data, isLoading, isError } = useReceivedShares();
  const shares = data?.data ?? [];

  if (isLoading) return <LoadingBlock />;
  if (isError)
    return <p className="text-center text-red-500">Failed to load.</p>;

  if (!shares.length) {
    return (
      <EmptyState
        icon={Inbox}
        title="Nothing shared with you yet"
        description="When someone shares a note with your email, it shows up here."
      />
    );
  }

  return (
    <Grid>
      {shares.map((share) => (
        <ShareCard
          key={share._id}
          color={share.note.color}
          title={share.note.title}
          meta={
            <>
              <p>From {share.owner.name}</p>
              <p className="text-xs text-[color:var(--note-muted)]">
                Shared {new Date(share.sharedAt).toLocaleDateString()}
                {share.expiresAt &&
                  ` · until ${new Date(share.expiresAt).toLocaleDateString()}`}
              </p>
            </>
          }
          badges={
            <>
              <span className="rounded-full bg-[color:var(--note-badge-bg)] text-[color:var(--note-badge-fg)] px-2 py-0.5 text-xs font-medium capitalize">
                {share.note.category}
              </span>
              <PermissionBadge permission={share.permission} />
              {share.note.attachmentCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--note-badge-bg)] text-[color:var(--note-badge-fg)] px-2 py-0.5 text-xs">
                  <Paperclip className="h-3 w-3" />
                  {share.note.attachmentCount}
                </span>
              )}
            </>
          }
          actions={
            <Button asChild size="sm">
              <Link to={`/dashboard/shared/${share.token}`}>
                <Eye className="h-4 w-4" />
                Open
              </Link>
            </Button>
          }
        />
      ))}
    </Grid>
  );
}

function SentList() {
  const { data, isLoading, isError } = useSentShares();
  const shares = data?.data ?? [];

  const [managing, setManaging] = useState(null);

  if (isLoading) return <LoadingBlock />;
  if (isError)
    return <p className="text-center text-red-500">Failed to load.</p>;

  if (!shares.length) {
    return (
      <EmptyState
        icon={Send}
        title="You haven't shared anything yet"
        description='Open a note and click "Share" to create a link.'
        buttonText="Go to Notes"
        buttonLink="/dashboard/notes"
      />
    );
  }

  return (
    <>
      <Grid>
        {shares.map((share) => (
          <ShareCard
            key={share._id}
            color={share.note.color}
            title={share.note.title}
            meta={
              <>
                <p className="truncate">
                  {share.recipients.length
                    ? `With ${(share.recipientDetails ?? share.recipients.map((email) => ({ email })))
                        .map((r) => r.name || r.email)
                        .join(", ")}`
                    : "No people added"}
                </p>
                <p className="text-xs text-[color:var(--note-muted)]">
                  {share.views} view{share.views === 1 ? "" : "s"}
                  {share.isExpired
                    ? " · expired"
                    : share.expiresAt
                      ? ` · until ${new Date(share.expiresAt).toLocaleDateString()}`
                      : ""}
                </p>
              </>
            }
            badges={
              <>
                <AccessBadge access={share.access} />
                <PermissionBadge permission={share.permission} />
              </>
            }
            actions={
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(buildShareLink(share.token))}
                >
                  <Copy className="h-4 w-4" />
                  Copy link
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setManaging({
                      _id: share.note._id,
                      title: share.note.title,
                      attachments: Array(share.note.attachmentCount).fill(null),
                    })
                  }
                >
                  <Settings2 className="h-4 w-4" />
                  Manage
                </Button>
              </>
            }
          />
        ))}
      </Grid>

      <ShareNoteDialog
        open={Boolean(managing)}
        onOpenChange={(open) => !open && setManaging(null)}
        note={managing}
      />
    </>
  );
}

function LoadingBlock() {
  return (
    <div className="flex justify-center py-16">
      <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
    </div>
  );
}

function SharedPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "sent" ? "sent" : "received";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-4xl font-bold">Shared</h1>
        <p className="mt-2 text-slate-500">
          Notes shared with you, and links you've shared with others.
        </p>
      </div>

      <div className="inline-flex rounded-lg border bg-white p-1">
        {TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() =>
              setSearchParams(key === "received" ? {} : { tab: key })
            }
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${
              tab === key
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {tab === "received" ? <ReceivedList /> : <SentList />}
    </div>
  );
}

export default SharedPage;
