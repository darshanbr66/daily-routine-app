import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Globe,
  Loader2,
  Lock,
  X,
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
  useNoteShare,
  useUpsertShare,
} from "../hooks/useShares";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EXPIRY_OPTIONS = [
  { value: "never", label: "Never expires" },
  { value: "1", label: "Expires in 1 day" },
  { value: "7", label: "Expires in 7 days" },
  { value: "30", label: "Expires in 30 days" },
];

function AccessOption({ active, icon: Icon, title, description, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition ${
        active
          ? "border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600"
          : "hover:bg-slate-50"
      }`}
    >
      <Icon
        className={`mt-0.5 h-4 w-4 shrink-0 ${
          active ? "text-indigo-600" : "text-slate-500"
        }`}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-slate-500">{description}</span>
      </span>
    </button>
  );
}

function ShareNoteDialog({ open, onOpenChange, note }) {
  const noteId = note?._id;

  const { data, isLoading } = useNoteShare(noteId, open);
  const share = data?.data ?? null;

  const upsertMutation = useUpsertShare();
  const deleteMutation = useDeleteShare();

  const [access, setAccess] = useState("public");
  const [emails, setEmails] = useState([]);
  const [emailInput, setEmailInput] = useState("");
  const [emailError, setEmailError] = useState("");
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [expiry, setExpiry] = useState("never");
  const [copied, setCopied] = useState(false);

  // Load current settings when the dialog opens / share loads
  useEffect(() => {
    if (!open) return;

    setAccess(share?.access ?? "public");
    setEmails(share?.recipients ?? []);
    setIncludeAttachments(share?.includeAttachments ?? true);
    setExpiry(share?.expiresAt ? "keep" : "never");
    setEmailInput("");
    setEmailError("");
    setCopied(false);
  }, [open, share]);

  const addEmails = (raw) => {
    const parts = raw
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    if (!parts.length) return true;

    const invalid = parts.find((e) => !EMAIL_RE.test(e));
    if (invalid) {
      setEmailError(`"${invalid}" is not a valid email.`);
      return false;
    }

    setEmails((prev) => [...new Set([...prev, ...parts])]);
    setEmailInput("");
    setEmailError("");
    return true;
  };

  const handleEmailKeyDown = (event) => {
    if (["Enter", ",", " ", "Tab"].includes(event.key) && emailInput.trim()) {
      event.preventDefault();
      addEmails(emailInput);
    } else if (
      event.key === "Backspace" &&
      !emailInput &&
      emails.length
    ) {
      setEmails((prev) => prev.slice(0, -1));
    }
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
    if (emailInput.trim() && !addEmails(emailInput)) return;

    const finalEmails = emailInput.trim()
      ? [
          ...new Set([
            ...emails,
            ...emailInput
              .split(/[\s,;]+/)
              .map((e) => e.trim().toLowerCase())
              .filter(Boolean),
          ]),
        ]
      : emails;

    if (access === "restricted" && finalEmails.length === 0) {
      setEmailError("Add at least one email for a private share.");
      return;
    }

    upsertMutation.mutate({
      noteId,
      access,
      recipients: finalEmails,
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-lg max-h-[90vh] overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">
            Share "{note?.title}"
          </DialogTitle>
          <DialogDescription>
            Recipients get a read-only view of this note. They always see
            the latest version.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
          </div>
        ) : (
          <div className="min-w-0 space-y-5">
            {/* Link */}

            {share && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Share link</label>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={buildShareLink(share.token)}
                    onFocus={(e) => e.target.select()}
                    className="min-w-0 flex-1 text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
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

            {/* Access */}

            <div className="space-y-2">
              <label className="text-sm font-medium">Who can view</label>
              <AccessOption
                active={access === "public"}
                icon={Globe}
                title="Anyone with the link"
                description="No sign-in needed. Anyone you send the link to can view it."
                onClick={() => setAccess("public")}
              />
              <AccessOption
                active={access === "restricted"}
                icon={Lock}
                title="Only people I add"
                description="App users see it after signing in. Others verify their email with a one-time code."
                onClick={() => setAccess("restricted")}
              />
            </div>

            {/* Recipients */}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                {access === "restricted"
                  ? "People with access"
                  : "Notify people (optional)"}
              </label>

              <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5 focus-within:ring-2 focus-within:ring-indigo-200">
                {emails.map((email) => (
                  <span
                    key={email}
                    className="flex max-w-full items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs"
                  >
                    <span className="truncate">{email}</span>
                    <button
                      type="button"
                      title="Remove"
                      onClick={() =>
                        setEmails((prev) => prev.filter((e) => e !== email))
                      }
                      className="text-slate-500 hover:text-red-500"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}

                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => {
                    setEmailInput(e.target.value);
                    setEmailError("");
                  }}
                  onKeyDown={handleEmailKeyDown}
                  onBlur={() => emailInput.trim() && addEmails(emailInput)}
                  placeholder={emails.length ? "" : "name@example.com"}
                  className="min-w-[140px] flex-1 bg-transparent py-1 text-sm outline-none"
                />
              </div>

              {emailError ? (
                <p className="text-xs text-red-500">{emailError}</p>
              ) : (
                <p className="text-xs text-slate-500">
                  Press Enter after each email. New people get an email with
                  the link, and app users also find it under "Shared".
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
                onChange={(e) => setExpiry(e.target.value)}
                className="h-10 w-full rounded-md border px-3 text-sm"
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

            {/* Footer */}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div>
                {share && (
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

              <div className="flex gap-2">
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
                  {share ? "Save changes" : "Create link"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default ShareNoteDialog;
