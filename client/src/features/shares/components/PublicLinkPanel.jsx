import { useEffect, useState } from "react";
import {
  CalendarClock,
  Check,
  Copy,
  Eye,
  KeyRound,
  Link2,
  Link2Off,
  Loader2,
  Pencil,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import {
  buildShareLink,
  copyToClipboard,
  linkErrorMessage,
  useCreateNoteLink,
  useNoteLinks,
  useRevokeNoteLink,
  useUpdateNoteLink,
} from "../hooks/useShares";
import {
  LINK_EDITOR_WARNING,
  LINK_EXPIRY_OPTIONS,
  PERMISSIONS,
  STATUS_LABELS,
  currentLink,
  expiresAtFor,
  linkChanges,
  linkStatus,
  maskedLink,
} from "../lib/linkSharing";

import AccessOption from "./AccessOption";

/**
 * Link URLs are shown only in the response that created them (the
 * server keeps a hash, not the link). They are kept here, in memory for
 * this browser tab, so the owner can still copy a link they just made
 * after closing and reopening the dialog. Never written to storage.
 */
const revealedLinks = new Map();

const dateTime = (value) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";

const STATUS_TONES = {
  success: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  warning: "bg-amber-50 text-amber-800 ring-amber-600/20",
  muted: "bg-slate-100 text-slate-600 ring-slate-500/20",
};

export function LinkStatusBadge({ status }) {
  const meta = STATUS_LABELS[status] || STATUS_LABELS.none;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset",
        STATUS_TONES[meta.tone]
      )}
    >
      {meta.label}
    </span>
  );
}

function ConfirmAction({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  destructive = false,
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            onClick={onConfirm}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function CopyField({ value, label, onCopy, copied }) {
  return (
    <div className="flex min-w-0 gap-2">
      <Input
        readOnly
        aria-label={label}
        value={value}
        onFocus={(e) => e.target.select()}
        className="h-9 min-w-0 flex-1 truncate font-mono text-xs"
      />
      <Button
        type="button"
        variant="outline"
        className="h-9 shrink-0"
        onClick={onCopy}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

function Detail({ label, children }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
        {label}
      </dt>
      <dd className="break-words text-sm text-slate-800">{children}</dd>
    </div>
  );
}

/**
 * Older "Anyone with the link" share link (view-only). It keeps working
 * until the owner stops it.
 */
function LegacyLinkCard({ share, onStop, stopping }) {
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const copy = async () => {
    await copyToClipboard(buildShareLink(share.token));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Earlier view-only link</p>
        <LinkStatusBadge status={share.isExpired ? "expired" : "active"} />
      </div>
      <p className="text-xs text-slate-500">
        Created before Viewer/Editor links. Anyone with it can view this
        note. Viewed {share.views} time{share.views === 1 ? "" : "s"}.
      </p>
      <CopyField
        value={buildShareLink(share.token)}
        label="Earlier view-only link"
        onCopy={copy}
        copied={copied}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="text-red-600 hover:text-red-700"
        disabled={stopping}
        onClick={() => setConfirm(true)}
      >
        {stopping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2Off className="h-4 w-4" />}
        Stop this link
      </Button>

      <ConfirmAction
        open={confirm}
        onOpenChange={setConfirm}
        destructive
        title="Stop the earlier link?"
        description="It stops working right away, for everyone who has it, including people you added or notified with it."
        confirmLabel="Stop link"
        onConfirm={onStop}
      />
    </div>
  );
}

/**
 * "Anyone with the link": create, copy, change, expire and revoke the
 * note's public link. Renders its own scrolling body and footer.
 */
function PublicLinkPanel({
  open,
  noteId,
  note,
  header,
  legacyShare,
  onStopLegacy,
  stoppingLegacy,
  onClose,
}) {
  const { data, isLoading, isError, refetch, isFetching } = useNoteLinks(
    noteId,
    open
  );
  const link = currentLink(data?.data);
  const status = linkStatus(link);

  const createMutation = useCreateNoteLink(noteId);
  const updateMutation = useUpdateNoteLink(noteId);
  const revokeMutation = useRevokeNoteLink(noteId);

  const [permission, setPermission] = useState("view");
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [expiry, setExpiry] = useState("never");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(null); // "revoke" | "replace"

  // Start from the link's settings whenever it (or the dialog) changes
  useEffect(() => {
    if (!open) return;
    setPermission(link?.permission ?? "view");
    setIncludeAttachments(link?.includeAttachments ?? true);
    setExpiry(link?.expiresAt ? "keep" : "never");
    setError("");
    setCopied(false);
  }, [open, link?._id, link?.permission, link?.includeAttachments, link?.expiresAt]);

  const revealedUrl = link ? revealedLinks.get(String(link._id)) : null;
  const changes = linkChanges(link, { permission, includeAttachments, expiry });
  const busy =
    createMutation.isPending ||
    updateMutation.isPending ||
    revokeMutation.isPending;

  const create = () => {
    setError("");
    createMutation.mutate(
      {
        noteId,
        permission,
        includeAttachments,
        expiresAt: expiry === "keep" ? link?.expiresAt ?? null : expiresAtFor(expiry),
      },
      {
        onSuccess: async (response) => {
          const created = response.data;
          revealedLinks.set(String(created._id), created.url);
          // Previous link (if any) is revoked by the server
          if (link) revealedLinks.delete(String(link._id));
          toast.success("Link created.");
          try {
            await navigator.clipboard.writeText(created.url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
            toast.success("Link copied.");
          } catch {
            // Clipboard blocked: the Copy button is right there
          }
        },
        onError: (err) =>
          setError(linkErrorMessage(err, "Couldn't create the link. Try again.")),
      }
    );
  };

  const save = () => {
    if (!changes) return;
    setError("");
    updateMutation.mutate(
      { linkId: link._id, ...changes },
      {
        onSuccess: () => toast.success("Link updated. Changes apply right away."),
        onError: (err) =>
          setError(linkErrorMessage(err, "Couldn't update the link. Try again.")),
      }
    );
  };

  const revoke = () => {
    setError("");
    revokeMutation.mutate(link._id, {
      onSuccess: () => {
        revealedLinks.delete(String(link._id));
        toast.success("Link turned off. It no longer works.");
      },
      onError: (err) =>
        setError(linkErrorMessage(err, "Couldn't turn the link off. Try again.")),
    });
  };

  const copy = async () => {
    await copyToClipboard(revealedUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const attachmentCount = note?.attachments?.length || 0;

  return (
    <>
      <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-x-hidden overflow-y-auto px-4 py-4">
        {header}

        {isLoading ? (
          <div className="flex justify-center py-8" aria-live="polite">
            <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
            <span className="sr-only">Loading link</span>
          </div>
        ) : isError ? (
          <div role="alert" className="space-y-2 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            <p>Couldn't load this note's link.</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-white"
              onClick={() => refetch()}
              disabled={isFetching}
            >
              <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
              Try again
            </Button>
          </div>
        ) : (
          <>
            {/* Active link details */}

            {link && (
              <section
                aria-label="Current link"
                className="space-y-3 rounded-lg border bg-slate-50/60 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <Link2 className="h-4 w-4 text-indigo-600" />
                    Current link
                  </p>
                  <LinkStatusBadge status={status} />
                </div>

                {revealedUrl ? (
                  <CopyField
                    value={revealedUrl}
                    label="Share link"
                    onCopy={copy}
                    copied={copied}
                  />
                ) : (
                  <div className="space-y-1.5">
                    <Input
                      readOnly
                      aria-label="Share link (hidden)"
                      value={maskedLink(window.location.origin, link.hint)}
                      className="h-9 min-w-0 truncate font-mono text-xs text-slate-500"
                    />
                    <p className="flex items-start gap-1.5 text-xs text-slate-500">
                      <KeyRound className="mt-px h-3.5 w-3.5 shrink-0" />
                      For security, a link is shown only once, when it's
                      created. Need it again? Create a new link: the old one
                      stops working.
                    </p>
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                  <Detail label="Access">
                    {PERMISSIONS[link.permission]?.title}
                  </Detail>
                  <Detail label="Expires">
                    {link.expiresAt ? dateTime(link.expiresAt) : "Never"}
                  </Detail>
                  <Detail label="Opened">
                    {link.opens} time{link.opens === 1 ? "" : "s"}
                  </Detail>
                  <Detail label="Created">{dateTime(link.createdAt)}</Detail>
                  <Detail label="Last opened">
                    {link.lastOpenedAt ? dateTime(link.lastOpenedAt) : "Not yet"}
                  </Detail>
                  <Detail label="Attachments">
                    {link.includeAttachments ? "Included" : "Not shared"}
                  </Detail>
                </dl>

                {status === "expired" && (
                  <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
                    <CalendarClock className="mt-px h-3.5 w-3.5 shrink-0" />
                    This link has expired and can't open the note. Choose a
                    new expiry and save to turn it back on.
                  </p>
                )}
              </section>
            )}

            {/* Permission */}

            <div className="space-y-2" role="radiogroup" aria-label="Link permission">
              <p className="text-sm font-medium">
                What can people with the link do?
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <AccessOption
                  active={permission === "view"}
                  icon={Eye}
                  title={PERMISSIONS.view.title}
                  description={PERMISSIONS.view.description}
                  onClick={() => setPermission("view")}
                />
                <AccessOption
                  active={permission === "edit"}
                  icon={Pencil}
                  title={PERMISSIONS.edit.title}
                  description={PERMISSIONS.edit.description}
                  onClick={() => setPermission("edit")}
                />
              </div>
              {permission === "edit" && (
                <p
                  role="note"
                  className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-900"
                >
                  <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>
                    {LINK_EDITOR_WARNING}{" "}
                    <span className="text-amber-800">
                      No sign-in is needed. Their changes appear in history
                      as "Shared-link editor", with the device and browser
                      they used.
                    </span>
                  </span>
                </p>
              )}
            </div>

            {/* Options */}

            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={includeAttachments}
                  onChange={(e) => setIncludeAttachments(e.target.checked)}
                />
                Include attachments
                {attachmentCount > 0 && (
                  <span className="text-xs text-slate-500">({attachmentCount})</span>
                )}
              </label>

              <select
                value={expiry}
                aria-label="Link expiry"
                onChange={(e) => setExpiry(e.target.value)}
                className="h-10 w-full min-w-0 truncate rounded-md border bg-white px-3 text-sm"
              >
                {link?.expiresAt && (
                  <option value="keep">
                    {status === "expired" ? "Expired" : "Expires"}{" "}
                    {dateTime(link.expiresAt)} (keep)
                  </option>
                )}
                {LINK_EXPIRY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            {error && (
              <p role="alert" className="rounded-md bg-red-50 px-2.5 py-2 text-xs text-red-700">
                {error}
              </p>
            )}

            {legacyShare && (
              <LegacyLinkCard
                share={legacyShare}
                onStop={onStopLegacy}
                stopping={stoppingLegacy}
              />
            )}
          </>
        )}
      </div>

      {/* Footer */}

      <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {link && (
            <>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => setConfirm("revoke")}
              >
                {revokeMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Link2Off className="h-4 w-4" />
                )}
                Revoke link
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirm("replace")}
              >
                <RefreshCw className="h-4 w-4" />
                New link
              </Button>
            </>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          {link ? (
            <Button type="button" onClick={save} disabled={busy || !changes}>
              {updateMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Save changes
            </Button>
          ) : (
            <Button
              type="button"
              onClick={create}
              disabled={busy || isLoading || isError}
            >
              {createMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Create link
            </Button>
          )}
        </div>
      </div>

      <ConfirmAction
        open={confirm === "revoke"}
        onOpenChange={(isOpen) => !isOpen && setConfirm(null)}
        destructive
        title="Revoke this link?"
        description="It stops working immediately for everyone who has it, including attachment downloads. This can't be undone; you can create a new link later."
        confirmLabel="Revoke link"
        onConfirm={revoke}
      />

      <ConfirmAction
        open={confirm === "replace"}
        onOpenChange={(isOpen) => !isOpen && setConfirm(null)}
        title="Create a new link?"
        description="The current link stops working immediately and a new one is created with the settings shown. Share the new link with the people who should keep access."
        confirmLabel="Create new link"
        onConfirm={create}
      />
    </>
  );
}

export default PublicLinkPanel;
