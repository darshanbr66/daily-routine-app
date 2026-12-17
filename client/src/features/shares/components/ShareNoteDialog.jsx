import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  Globe,
  Loader2,
  Lock,
  Pencil,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import {
  buildShareLink,
  copyToClipboard,
  useDeleteShare,
  useNoteLinks,
  useNoteShare,
  useUpsertShare,
} from "../hooks/useShares";
import {
  currentLink,
  initialAccessMode,
  linkStatus,
} from "../lib/linkSharing";

import AccessOption from "./AccessOption";
import PublicLinkPanel, { LinkStatusBadge } from "./PublicLinkPanel";
import RecipientInput from "./RecipientInput";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EXPIRY_OPTIONS = [
  { value: "never", label: "Never expires" },
  { value: "1", label: "Expires in 1 day" },
  { value: "7", label: "Expires in 7 days" },
  { value: "30", label: "Expires in 30 days" },
];

function ShareNoteDialog({ open, onOpenChange, note }) {
  const noteId = note?._id;

  const { data, isLoading } = useNoteShare(noteId, open);
  const share = data?.data ?? null;

  // Public links ("Anyone with the link") live beside the people share
  const linksQuery = useNoteLinks(noteId, open);
  const link = currentLink(linksQuery.data?.data);

  // "link": Anyone with the link · "restricted": Only people I add
  const [mode, setMode] = useState("link");
  const modeChosenRef = useRef(false);

  const upsertMutation = useUpsertShare();
  const deleteMutation = useDeleteShare();

  const [permission, setPermission] = useState("view");
  // [{ email, userId?, name?, avatar? }] — userId only for users picked from search
  const [recipients, setRecipients] = useState([]);
  const suggestionsOpenRef = useRef(false);
  const [emailInput, setEmailInput] = useState("");
  const [emailError, setEmailError] = useState("");
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [expiry, setExpiry] = useState("never");
  const [copied, setCopied] = useState(false);

  // Open on the panel that matches how the note is shared, once per
  // opening (later refetches don't move the owner to another panel)
  useEffect(() => {
    if (!open) {
      modeChosenRef.current = false;
      return;
    }
    if (modeChosenRef.current || isLoading || linksQuery.isLoading) return;

    modeChosenRef.current = true;
    setMode(initialAccessMode({ links: linksQuery.data?.data, share }));
  }, [open, isLoading, linksQuery.isLoading, linksQuery.data, share]);

  // Load current settings when the dialog opens / share loads
  useEffect(() => {
    if (!open) return;

    setPermission(share?.permission === "edit" ? "edit" : "view");
    setRecipients(
      share?.recipientDetails ??
        (share?.recipients ?? []).map((email) => ({ email }))
    );
    setIncludeAttachments(share?.includeAttachments ?? true);
    setExpiry(share?.expiresAt ? "keep" : "never");
    setEmailInput("");
    setEmailError("");
    setCopied(false);
  }, [open, share]);

  /**
   * Add typed text as plain emails (not linked to an account).
   * Returns the updated list, or null if something isn't an email.
   */
  const addEmails = (raw) => {
    const parts = raw
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    if (!parts.length) return recipients;

    const invalid = parts.find((e) => !EMAIL_RE.test(e));
    if (invalid) {
      setEmailError(
        `"${invalid}" is not a valid email. Pick a person from the list or enter a full email.`
      );
      return null;
    }

    const known = new Set(recipients.map((r) => r.email));
    const next = [
      ...recipients,
      ...[...new Set(parts)]
        .filter((email) => !known.has(email))
        .map((email) => ({ email })),
    ];

    setRecipients(next);
    setEmailInput("");
    setEmailError("");
    return next;
  };

  const addUser = (user) => {
    setRecipients((prev) => {
      // Picking a registered user replaces a typed entry for the same email
      const rest = prev.filter(
        (r) => r.userId !== user.id && r.email !== user.email
      );
      return [
        ...rest,
        {
          email: user.email,
          userId: user.id,
          name: user.name,
          avatar: user.avatar,
        },
      ];
    });
    setEmailInput("");
    setEmailError("");
  };

  const computeExpiresAt = () => {
    if (expiry === "keep") return share?.expiresAt ?? null;
    if (expiry === "never") return null;

    const date = new Date();
    date.setDate(date.getDate() + Number(expiry));
    return date.toISOString();
  };

  const handleSave = () => {
    // Include anything still typed in the box
    const finalRecipients = emailInput.trim()
      ? addEmails(emailInput)
      : recipients;
    if (!finalRecipients) return;

    if (finalRecipients.length === 0) {
      setEmailError("Add at least one email for a private share.");
      return;
    }

    // Editors must be registered accounts picked from search
    if (permission === "edit" && !finalRecipients.some((r) => r.userId)) {
      setEmailError(
        "Editors need a Daily Routine account. Pick at least one person from the search results."
      );
      return;
    }

    upsertMutation.mutate({
      noteId,
      // This panel is "Only people I add"; anyone-with-the-link sharing
      // is managed by the public link panel
      access: "restricted",
      permission,
      // Registered users go by account id; the server looks up their email
      recipients: finalRecipients.map((r) =>
        r.userId ? { userId: r.userId } : r.email
      ),
      includeAttachments,
      expiresAt: computeExpiresAt(),
    });
  };

  const handleCopy = async () => {
    await copyToClipboard(buildShareLink(share.token));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleStop = () => {
    deleteMutation.mutate(share._id);
  };

  const isSaving = upsertMutation.isPending;

  // Older "Anyone with the link" share link (view-only), still working
  const legacyPublicShare = share?.access === "public" ? share : null;
  const restrictedShare = share?.access === "restricted" ? share : null;

  const peopleCount = restrictedShare?.recipients?.length ?? 0;

  const modeChooser = (
    <div className="space-y-2">
      {share?.legacyPublicEdit && (
        <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
          <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />
          For security, the earlier link no longer lets anyone edit. Create
          an Editor link below, or add editors under "Only people I add".
        </p>
      )}

      <div
        className="grid gap-2 sm:grid-cols-2"
        role="radiogroup"
        aria-label="Link access"
      >
        <AccessOption
          active={mode === "link"}
          icon={Globe}
          title="Anyone with the link"
          description="No account or sign-in needed. Choose Viewer or Editor."
          badge={
            link ? <LinkStatusBadge status={linkStatus(link)} /> : null
          }
          onClick={() => setMode("link")}
        />
        <AccessOption
          active={mode === "restricted"}
          icon={Lock}
          title="Only people I add"
          description="App users sign in; others verify their email with a code."
          badge={
            peopleCount ? (
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                {peopleCount} {peopleCount === 1 ? "person" : "people"}
              </span>
            ) : null
          }
          onClick={() => setMode("restricted")}
        />
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* sm:max-w-lg is needed to override the base sm:max-w-sm */}
      <DialogContent
        onEscapeKeyDown={(event) => {
          // First Escape closes the suggestions, not the dialog
          if (suggestionsOpenRef.current) event.preventDefault();
        }}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="min-w-0 shrink-0 border-b px-4 py-3 pr-12">
          <DialogTitle className="truncate leading-normal" title={note?.title}>
            Share "{note?.title}"
          </DialogTitle>
          <DialogDescription>
            Recipients always see the latest version of this note.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-10" aria-live="polite">
            <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
            <span className="sr-only">Loading sharing settings</span>
          </div>
        ) : mode === "link" ? (
          <PublicLinkPanel
            open={open}
            noteId={noteId}
            note={note}
            header={modeChooser}
            legacyShare={legacyPublicShare}
            onStopLegacy={handleStop}
            stoppingLegacy={deleteMutation.isPending}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <>
          <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-x-hidden overflow-y-auto px-4 py-4">
            {modeChooser}

            {/* Link */}

            {restrictedShare && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Invitation link</label>
                <div className="flex min-w-0 gap-2">
                  <Input
                    readOnly
                    aria-label="Share link"
                    value={buildShareLink(share.token)}
                    onFocus={(e) => e.target.select()}
                    className="h-9 min-w-0 flex-1 truncate font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="h-9 shrink-0"
                    onClick={handleCopy}
                  >
                    {copied ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="text-xs text-slate-500">
                  {share.isExpired
                    ? "This link has expired. Choose a new expiry and save to reactivate it."
                    : `Viewed ${share.views} time${share.views === 1 ? "" : "s"}${
                        share.expiresAt
                          ? ` · expires ${new Date(share.expiresAt).toLocaleString()}`
                          : ""
                      }`}
                </p>
              </div>
            )}

            {/* Permission */}

            <div className="space-y-2" role="radiogroup" aria-label="Permission">
              <label className="text-sm font-medium">
                What can recipients do?
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                <AccessOption
                  active={permission === "view"}
                  icon={Eye}
                  title="Viewer"
                  description="Can only view the note and its attachments."
                  onClick={() => setPermission("view")}
                />
                <AccessOption
                  active={permission === "edit"}
                  icon={Pencil}
                  title="Editor"
                  description="People you pick can edit the note and its attachments."
                  onClick={() => setPermission("edit")}
                />
              </div>
              {permission === "edit" && (
                <p className="flex items-start gap-1.5 rounded-md bg-indigo-50 px-2.5 py-2 text-xs text-indigo-900">
                  <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" />
                  Only people you pick from the search (signed in to their
                  Daily Routine account) can edit. People added by email can
                  view only. Every change is recorded in the note's activity.
                </p>
              )}
            </div>

            {/* Recipients */}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                People with access
              </label>

              <RecipientInput
                recipients={recipients}
                value={emailInput}
                onValueChange={(v) => {
                  setEmailInput(v);
                  setEmailError("");
                }}
                onSelectUser={addUser}
                onCommitTyped={(raw) => Boolean(addEmails(raw))}
                onRemove={(r) =>
                  setRecipients((prev) => prev.filter((x) => x !== r))
                }
                onRemoveLast={() =>
                  setRecipients((prev) => prev.slice(0, -1))
                }
                onOpenChange={(isOpen) => {
                  suggestionsOpenRef.current = isOpen;
                }}
                placeholder={
                  recipients.length ? "" : "Search by name, email or user ID"
                }
              />

              {emailError ? (
                <p className="text-xs text-red-500">{emailError}</p>
              ) : (
                <p className="text-xs text-slate-500">
                  Search for people by name, email or user ID, or enter any
                  email. New people get an email with the link, and app users
                  also find it under "Shared".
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
                {note?.attachments?.length > 0 && (
                  <span className="text-xs text-slate-500">
                    ({note.attachments.length})
                  </span>
                )}
              </label>

              <select
                value={expiry}
                aria-label="Link expiry"
                onChange={(e) => setExpiry(e.target.value)}
                className="h-10 w-full min-w-0 truncate rounded-md border bg-white px-3 text-sm"
              >
                {share?.expiresAt && (
                  <option value="keep">
                    {share.isExpired ? "Expired" : "Expires"}{" "}
                    {new Date(share.expiresAt).toLocaleString()} (keep)
                  </option>
                )}
                {EXPIRY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

          </div>

            {/* Footer */}

            <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex">
                {restrictedShare && (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={handleStop}
                    disabled={deleteMutation.isPending}
                  >
                    {deleteMutation.isPending && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}
                    Stop sharing
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Close
                </Button>
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={isSaving}
                >
                  {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  {restrictedShare ? "Save changes" : "Share"}
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default ShareNoteDialog;
