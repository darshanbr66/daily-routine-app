import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  CalendarClock,
  Clock,
  Crown,
  Eye,
  History,
  Pencil,
  Users,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import PersonAvatar, { AvatarStack } from "./PersonAvatar";
import { dateTimeLabel } from "./activityFormat";

dayjs.extend(relativeTime);

const ROLES = {
  owner: {
    label: "Owner",
    icon: Crown,
    tone: "bg-indigo-50 text-indigo-700 ring-indigo-600/15",
  },
  editor: {
    label: "Editor",
    icon: Pencil,
    tone: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  },
  viewer: {
    label: "Viewer",
    icon: Eye,
    tone: "bg-slate-100 text-slate-700 ring-slate-500/15",
  },
};

export function RoleBadge({ role, className, you = false }) {
  const meta = ROLES[role] || ROLES.viewer;
  const Icon = meta.icon;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        meta.tone,
        className
      )}
    >
      <Icon className="h-3 w-3" />
      {you ? `You · ${meta.label}` : meta.label}
    </span>
  );
}

const CATEGORY_TONES = {
  personal: "bg-sky-50 text-sky-700",
  work: "bg-violet-50 text-violet-700",
  study: "bg-amber-50 text-amber-800",
  ideas: "bg-pink-50 text-pink-700",
  other: "bg-slate-100 text-slate-700",
};

/**
 * Title, category, your access, owner, last update and people.
 */
function SharedNoteHeader({ share, onEdit, onHistory, editing }) {
  const { note } = share;
  const updatedAt = note.contentUpdatedAt || note.updatedAt;

  return (
    <header className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded-full px-2.5 py-0.5 text-xs font-medium capitalize",
              CATEGORY_TONES[note.category] || CATEGORY_TONES.other
            )}
          >
            {note.category}
          </span>
          <RoleBadge role={share.role} you />
          {share.expiresAt && (
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <CalendarClock className="h-3.5 w-3.5" />
              Available until {dateTimeLabel(share.expiresAt)}
            </span>
          )}
        </div>

        {share.canEdit && !editing && (
          <div className="flex shrink-0 flex-wrap gap-2">
            {/* Not for anonymous public-link editors (see canViewActivity) */}
            {share.canViewActivity && (
              <Button type="button" variant="outline" size="sm" onClick={onHistory}>
                <History className="h-4 w-4" />
                <span className="hidden sm:inline">Version history</span>
                <span className="sm:hidden">History</span>
              </Button>
            )}
            <Button type="button" size="sm" onClick={onEdit}>
              <Pencil className="h-4 w-4" />
              Edit note
            </Button>
          </div>
        )}
      </div>

      <h1 className="mt-4 break-words text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
        {note.title}
      </h1>

      <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-slate-500">
        <span className="flex min-w-0 items-center gap-2">
          <PersonAvatar
            name={share.owner?.name || share.ownerName}
            avatar={share.owner?.avatar}
            size="sm"
          />
          <span className="min-w-0 truncate">
            {share.isOwner ? (
              "Your note"
            ) : (
              <>
                Owned by{" "}
                <span className="font-medium text-slate-800">
                  {share.owner?.name || share.ownerName}
                </span>
              </>
            )}
          </span>
        </span>

        <span
          className="flex items-center gap-1.5"
          title={dateTimeLabel(updatedAt)}
        >
          <Clock className="h-4 w-4 shrink-0 text-slate-400" />
          <span>
            Updated {dayjs(updatedAt).fromNow()}
            {note.lastEditedBy && (
              <>
                {" "}by{" "}
                <span className="font-medium text-slate-800">
                  {note.lastEditedBy}
                </span>
              </>
            )}
          </span>
        </span>

        {share.collaborators?.length > 1 || share.otherCollaborators > 0 ? (
          <span className="flex items-center gap-2">
            <AvatarStack
              people={share.collaborators}
              extra={share.otherCollaborators}
              size="xs"
            />
            <span className="flex items-center gap-1">
              <Users className="h-4 w-4 text-slate-400" />
              {share.collaborators.length + (share.otherCollaborators || 0)}{" "}
              people
            </span>
          </span>
        ) : null}
      </div>
    </header>
  );
}

export default SharedNoteHeader;
