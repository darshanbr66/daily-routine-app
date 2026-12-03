import { useEffect, useState } from "react";
import { Columns2, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import RichContent from "@/components/common/RichContent";
import { cn } from "@/lib/utils";

import { restoreShareVersion } from "../../api/share.api";
import {
  useShareVersion,
  useShareVersions,
} from "../../hooks/useNoteHistory";

import PersonAvatar from "./PersonAvatar";
import { dateTimeLabel } from "./activityFormat";

function VersionContent({ token, revision, label }) {
  const { data, isLoading, error } = useShareVersion(token, revision);

  return (
    <div className="flex min-w-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white">
      {label && (
        <div className="border-b border-slate-100 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        {isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
          </div>
        ) : error ? (
          <p className="text-sm text-slate-500">
            {error.response?.data?.message || "Couldn't load this version."}
          </p>
        ) : (
          <>
            <h3 className="mb-3 break-words text-lg font-semibold text-slate-900">
              {data.title}
            </h3>
            <RichContent
              content={data.content}
              className="text-[15px] leading-7"
            />
          </>
        )}
      </div>
    </div>
  );
}

function VersionRow({ version, active, onSelect }) {
  const author = version.authorName || "Unknown author";

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition",
          active ? "bg-indigo-50 ring-1 ring-indigo-200" : "hover:bg-slate-50"
        )}
      >
        <PersonAvatar name={author} size="xs" className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="text-sm font-medium text-slate-900">
              Version {version.revision}
            </span>
            {version.current && (
              <span className="rounded-full bg-emerald-100 px-1.5 py-px text-[10px] font-semibold uppercase text-emerald-700">
                Current
              </span>
            )}
          </span>
          <span className="block truncate text-xs text-slate-500">
            {author}
          </span>
          <span className="block text-xs text-slate-400">
            {version.savedAt ? dateTimeLabel(version.savedAt) : "Date unknown"}
          </span>
          {version.restoredFrom !== null &&
            version.restoredFrom !== undefined && (
              <span className="block text-xs text-indigo-600">
                Restored from version {version.restoredFrom}
              </span>
            )}
        </span>
      </button>
    </li>
  );
}

/**
 * Browse versions, compare one with the version before it, and (owner
 * only) restore one. Restoring creates a new version; nothing is lost.
 *
 * initial: { revision, compareWith? } to open on a specific change.
 */
function VersionHistoryDialog({
  open,
  onOpenChange,
  token,
  canRestore,
  currentRevision,
  initial,
  onRestored,
}) {
  const { data: versions = [], isLoading } = useShareVersions(token, open);

  const [selected, setSelected] = useState(null);
  const [compareWith, setCompareWith] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(initial?.revision ?? currentRevision ?? null);
    setCompareWith(initial?.compareWith ?? null);
    setConfirming(false);
  }, [open, initial, currentRevision]);

  const selectedVersion = versions.find((v) => v.revision === selected);
  const previous = versions.find((v) => v.revision < (selected ?? -1));
  const comparing = Number.isInteger(compareWith);

  const handleRestore = async () => {
    if (!confirming) {
      setConfirming(true);
      return;
    }

    setRestoring(true);
    try {
      const res = await restoreShareVersion({
        token,
        revision: selected,
        baseRevision: currentRevision,
      });
      toast.success(`Version ${selected} restored as a new version.`);
      onRestored(res);
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error.response?.data?.message || "Couldn't restore this version."
      );
    } finally {
      setRestoring(false);
      setConfirming(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(44rem,calc(100dvh-2rem))] w-[calc(100%-2rem)] max-w-5xl flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="shrink-0 border-b px-5 py-3 pr-12">
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>
            Every saved change to the title or content is kept.
            {canRestore
              ? " Restoring a version saves it as a new version."
              : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Version list */}
          <aside className="max-h-48 shrink-0 overflow-y-auto border-b bg-slate-50/60 p-2 md:max-h-none md:w-64 md:border-r md:border-b-0">
            {isLoading ? (
              <div className="flex justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
              </div>
            ) : (
              <ul className="space-y-1">
                {versions.map((v) => (
                  <VersionRow
                    key={v.revision}
                    version={v}
                    active={v.revision === selected}
                    onSelect={() => {
                      setSelected(v.revision);
                      setCompareWith(null);
                      setConfirming(false);
                    }}
                  />
                ))}
              </ul>
            )}
          </aside>

          {/* Preview */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 bg-slate-50/40 p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 text-sm text-slate-600">
                {selectedVersion ? (
                  <>
                    <span className="font-medium text-slate-900">
                      Version {selectedVersion.revision}
                    </span>
                    {selectedVersion.authorName &&
                      ` by ${selectedVersion.authorName}`}
                  </>
                ) : (
                  "Select a version"
                )}
              </p>

              <div className="flex flex-wrap gap-2">
                {previous && (
                  <Button
                    type="button"
                    size="sm"
                    variant={comparing ? "secondary" : "outline"}
                    onClick={() =>
                      setCompareWith(comparing ? null : previous.revision)
                    }
                  >
                    <Columns2 className="h-4 w-4" />
                    {comparing ? "Hide comparison" : "Compare with previous"}
                  </Button>
                )}

                {canRestore && selectedVersion && !selectedVersion.current && (
                  <Button
                    type="button"
                    size="sm"
                    variant={confirming ? "default" : "outline"}
                    disabled={restoring}
                    onClick={handleRestore}
                  >
                    {restoring ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="h-4 w-4" />
                    )}
                    {confirming ? "Confirm restore" : "Restore this version"}
                  </Button>
                )}
              </div>
            </div>

            {Number.isInteger(selected) && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
                {comparing && (
                  <VersionContent
                    token={token}
                    revision={compareWith}
                    label={`Before · version ${compareWith}`}
                  />
                )}
                <VersionContent
                  token={token}
                  revision={selected}
                  label={
                    comparing ? `After · version ${selected}` : undefined
                  }
                />
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default VersionHistoryDialog;
