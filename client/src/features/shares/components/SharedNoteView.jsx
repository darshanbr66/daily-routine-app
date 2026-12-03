import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import {
  Download,
  Eye,
  Link2Off,
  Loader2,
  Lock,
  Mail,
  Paperclip,
  Pencil,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RichContent from "@/components/common/RichContent";
import RichTextEditor from "@/components/common/LazyRichTextEditor";
import { MAX_NOTE_CONTENT_LENGTH } from "@/lib/richText";
import { noteSurfaceStyle } from "@/lib/noteColors";

import AttachmentItem, {
  AttachmentAction,
} from "@/features/notes/components/AttachmentItem";
import {
  ACCEPTED_FILE_TYPES,
  MAX_ATTACHMENT_SIZE_MB,
  isPreviewable,
} from "@/features/notes/hooks/useNoteAttachments";

import {
  deleteSharedAttachment,
  fetchPublicAttachment,
  getPublicShare,
  requestShareCode,
  setViewerToken,
  updateSharedNote,
  uploadSharedAttachment,
  verifyShareCode,
} from "../api/share.api";

// Must match the server's limits
const MAX_TITLE_LENGTH = 150;

const apiError = (error, fallback) =>
  error.response?.data?.message || fallback;

// The link was downgraded to view-only, stopped, or expired
const accessChanged = (error) =>
  [403, 404, 410].includes(error.response?.status);

const openSharedAttachment = async (token, attachment, download) => {
  const viewWindow = download ? null : window.open("", "_blank");

  try {
    const blob = await fetchPublicAttachment({
      token,
      fileId: attachment.fileId,
    });

    const url = URL.createObjectURL(
      new Blob([blob], { type: attachment.mimeType })
    );

    if (viewWindow) {
      viewWindow.location.href = url;
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }

    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    viewWindow?.close();
    toast.error("Failed to open file.");
  }
};

/* ---------------------------- Status card ---------------------------- */

function StatusCard({ icon: Icon, title, children }) {
  return (
    <div className="mx-auto max-w-md rounded-xl border bg-white p-8 text-center shadow-sm">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-indigo-50">
        <Icon className="h-6 w-6 text-indigo-600" />
      </div>
      <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
      <div className="mt-2 text-sm text-slate-600">{children}</div>
    </div>
  );
}

/* ---------------------------- Verify form ---------------------------- */

function VerifyAccess({ token, ownerName, signedInEmail, onVerified }) {
  const [step, setStep] = useState("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const errorMessage = (error, fallback) =>
    error.response?.data?.message || fallback;

  const sendCode = async (event) => {
    event?.preventDefault();
    if (!email.trim()) return;

    setBusy(true);
    try {
      const res = await requestShareCode({ token, email: email.trim() });
      toast.success(res.message);
      setStep("code");
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't send the code."));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event) => {
    event.preventDefault();

    setBusy(true);
    try {
      const res = await verifyShareCode({
        token,
        email: email.trim(),
        code: code.trim(),
      });
      setViewerToken(token, res.viewerToken);
      onVerified();
    } catch (error) {
      toast.error(errorMessage(error, "Verification failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StatusCard icon={Lock} title="This note is private">
      <p>
        <strong>{ownerName}</strong> shared this note with specific people.
        Verify your email to view it.
      </p>

      {signedInEmail && (
        <p className="mt-2 text-xs text-slate-500">
          You're signed in as {signedInEmail}, which doesn't have access.
        </p>
      )}

      {step === "email" ? (
        <form onSubmit={sendCode} className="mt-5 space-y-3 text-left">
          <Input
            type="email"
            required
            autoFocus
            placeholder="Your email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Mail className="h-4 w-4" />
            )}
            Send verification code
          </Button>
        </form>
      ) : (
        <form onSubmit={verify} className="mt-5 space-y-3 text-left">
          <p className="text-center text-xs text-slate-500">
            If <strong>{email}</strong> has access, we sent it a 6-digit code.
          </p>
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            autoFocus
            maxLength={6}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="text-center text-lg tracking-[0.5em]"
          />
          <Button
            type="submit"
            className="w-full"
            disabled={busy || code.length !== 6}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Verify and view
          </Button>
          <div className="flex justify-between text-xs">
            <button
              type="button"
              className="text-slate-500 hover:underline"
              onClick={() => {
                setStep("email");
                setCode("");
              }}
            >
              Use a different email
            </button>
            <button
              type="button"
              className="text-indigo-600 hover:underline"
              disabled={busy}
              onClick={sendCode}
            >
              Resend code
            </button>
          </div>
        </form>
      )}
    </StatusCard>
  );
}

/* ------------------------- Permission banner ------------------------- */

function PermissionBadge({ canEdit }) {
  const Icon = canEdit ? Pencil : Eye;

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
        canEdit
          ? "bg-emerald-100 text-emerald-800"
          : "bg-slate-100 text-slate-700"
      }`}
    >
      <Icon className="h-3 w-3" />
      {canEdit ? "Can edit" : "View only"}
    </span>
  );
}

/* ---------------------------- Attachments ---------------------------- */

function SharedAttachments({ token, share, onShareUpdated, onAccessLost }) {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  const attachments = share.note.attachments;
  const canManage = share.canManageAttachments;
  const max = share.maxAttachments ?? 10;

  if (!attachments.length && !canManage) return null;

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";

    let room = max - attachments.length;

    setUploading(true);
    for (const file of files) {
      if (room <= 0) {
        toast.error(`A note can have at most ${max} attachments.`);
        break;
      }
      if (file.size > MAX_ATTACHMENT_SIZE_MB * 1024 * 1024) {
        toast.error(`${file.name} is larger than ${MAX_ATTACHMENT_SIZE_MB}MB.`);
        continue;
      }

      try {
        const res = await uploadSharedAttachment({ token, file });
        onShareUpdated(res);
        room -= 1;
        toast.success(`${file.name} uploaded.`);
      } catch (error) {
        toast.error(`${file.name}: ${apiError(error, "upload failed.")}`);
        if (accessChanged(error)) {
          onAccessLost();
          break;
        }
      }
    }
    setUploading(false);
  };

  const handleDelete = async (attachment) => {
    setDeletingId(attachment.fileId);
    try {
      const res = await deleteSharedAttachment({
        token,
        fileId: attachment.fileId,
      });
      onShareUpdated(res);
      toast.success("File deleted.");
    } catch (error) {
      toast.error(apiError(error, "Failed to delete file."));
      if (accessChanged(error)) onAccessLost();
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="min-w-0 rounded-xl border bg-white p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Paperclip className="h-4 w-4" />
          Attachments ({attachments.length}
          {canManage && `/${max}`})
        </h2>

        {canManage && (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading || attachments.length >= max}
              onClick={() => inputRef.current?.click()}
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {uploading ? "Uploading..." : "Upload file"}
            </Button>
            <input
              ref={inputRef}
              type="file"
              multiple
              accept={ACCEPTED_FILE_TYPES}
              className="hidden"
              onChange={handleFiles}
            />
          </>
        )}
      </div>

      {attachments.length === 0 ? (
        <p className="text-xs text-slate-500">
          No attachments yet. Images, PDF, Word, Excel, PowerPoint, TXT or
          CSV — up to {MAX_ATTACHMENT_SIZE_MB}MB each.
        </p>
      ) : (
        <ul className="space-y-2">
          {attachments.map((attachment) => {
            const previewable = isPreviewable(attachment.mimeType);

            return (
              <AttachmentItem
                key={attachment.fileId}
                filename={attachment.filename}
                mimeType={attachment.mimeType}
                size={attachment.size}
                onOpen={() =>
                  openSharedAttachment(token, attachment, !previewable)
                }
                actions={
                  <>
                    {previewable && (
                      <AttachmentAction
                        icon={Eye}
                        label="View"
                        onClick={() =>
                          openSharedAttachment(token, attachment, false)
                        }
                      />
                    )}
                    <AttachmentAction
                      icon={Download}
                      label="Download"
                      onClick={() =>
                        openSharedAttachment(token, attachment, true)
                      }
                    />
                    {canManage && (
                      <AttachmentAction
                        icon={Trash2}
                        label="Delete"
                        destructive
                        loading={deletingId === attachment.fileId}
                        onClick={() => handleDelete(attachment)}
                      />
                    )}
                  </>
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ----------------------------- Edit form ----------------------------- */

function EditNoteForm({ token, note, onSaved, onCancel, onAccessLost }) {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content || "");
  const [saving, setSaving] = useState(false);

  const titleError = !title.trim()
    ? "Title is required."
    : title.trim().length > MAX_TITLE_LENGTH
      ? `Title cannot exceed ${MAX_TITLE_LENGTH} characters.`
      : "";
  const contentError =
    content.length > MAX_NOTE_CONTENT_LENGTH
      ? "This note is too long. Split it into smaller notes."
      : "";

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (titleError || contentError) return;

    setSaving(true);
    try {
      const res = await updateSharedNote({ token, title, content });
      onSaved(res);
      toast.success("Note updated.");
    } catch (error) {
      toast.error(apiError(error, "Failed to save the note."));
      if (accessChanged(error)) {
        onCancel();
        onAccessLost();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="min-w-0 space-y-3">
      <div>
        <Input
          aria-label="Title"
          value={title}
          maxLength={MAX_TITLE_LENGTH}
          onChange={(e) => setTitle(e.target.value)}
          className="h-10 bg-white text-base font-semibold text-slate-900"
        />
        {titleError && (
          <p className="mt-1 inline-block rounded bg-white px-1.5 py-0.5 text-xs text-red-700">{titleError}</p>
        )}
      </div>

      <div>
        <RichTextEditor
          value={content}
          onChange={setContent}
          invalid={Boolean(contentError)}
          placeholder="Write your note..."
        />
        {contentError && (
          <p className="mt-1 inline-block rounded bg-white px-1.5 py-0.5 text-xs text-red-700">{contentError}</p>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="bg-white text-slate-900"
          onClick={onCancel}
          disabled={saving}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={saving || Boolean(titleError || contentError)}
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Save changes
        </Button>
      </div>
    </form>
  );
}

/* ----------------------------- Main view ----------------------------- */

function SharedNoteView({ token }) {
  const queryClient = useQueryClient();

  const { initialized, user } = useSelector((state) => state.auth);
  const [editing, setEditing] = useState(false);

  const queryKey = ["publicShare", token, user?.email ?? null];

  // Wait for session restore so app users are recognised
  const { data, error, isLoading } = useQuery({
    queryKey,
    queryFn: () => getPublicShare(token),
    enabled: Boolean(token) && initialized,
    retry: false,
    refetchOnWindowFocus: false,
  });

  // Edit responses carry the same payload as a fresh load
  const handleShareUpdated = (response) =>
    queryClient.setQueryData(queryKey, response);

  // A failed edit may mean access changed (downgraded / stopped / expired)
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["publicShare", token] });

  if (!initialized || isLoading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
      </div>
    );
  }

  if (error) {
    const status = error.response?.status;
    const body = error.response?.data;

    if (status === 403 && body?.requiresVerification) {
      return (
        <VerifyAccess
          token={token}
          ownerName={body.ownerName}
          signedInEmail={user?.email}
          onVerified={refresh}
        />
      );
    }

    return (
      <StatusCard
        icon={Link2Off}
        title={status === 410 ? "Link expired" : "Link not available"}
      >
        {body?.message ||
          "This link is invalid or the owner stopped sharing it."}
      </StatusCard>
    );
  }

  const share = data?.data;
  const note = share?.note;

  if (!note) return null;

  const canEdit = Boolean(share.canEdit);

  return (
    <article className="mx-auto min-w-0 max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm text-slate-500">
          {share.isOwner ? (
            "Preview of your shared note"
          ) : (
            <>
              Shared by{" "}
              <strong className="text-slate-700">{share.ownerName}</strong>
            </>
          )}
          {share.expiresAt &&
            ` · available until ${new Date(share.expiresAt).toLocaleString()}`}
        </p>
        <PermissionBadge canEdit={canEdit} />
      </div>

      {canEdit && !share.isOwner && (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          You have editing access. Changes are saved to{" "}
          {share.ownerName}'s note and seen by everyone with the link.
        </p>
      )}

      <div
        className="min-w-0 rounded-xl border border-[color:var(--note-border)] p-4 shadow-sm sm:p-6"
        // User's colour as background; readable text colours on top of it
        style={noteSurfaceStyle(note.color)}
      >
        {editing && canEdit ? (
          <EditNoteForm
            token={token}
            note={note}
            onSaved={(res) => {
              handleShareUpdated(res);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
            onAccessLost={refresh}
          />
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
              <h1 className="min-w-0 flex-1 basis-60 break-words text-xl font-bold text-[color:var(--note-fg)] sm:text-2xl">
                {note.title}
              </h1>
              <div className="flex shrink-0 items-center gap-2">
                <span className="rounded-full bg-[color:var(--note-badge-bg)] px-2 py-1 text-xs font-medium capitalize text-[color:var(--note-badge-fg)]">
                  {note.category}
                </span>
                {canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="bg-white text-slate-900"
                    onClick={() => setEditing(true)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                )}
              </div>
            </div>

            <RichContent content={note.content} background={note.color} />
          </>
        )}

        <p className="mt-6 border-t border-[color:var(--note-border)] pt-3 text-xs text-[color:var(--note-muted)]">
          Last updated {new Date(note.updatedAt).toLocaleString()}
        </p>
      </div>

      <SharedAttachments
        token={token}
        share={share}
        onShareUpdated={handleShareUpdated}
        onAccessLost={refresh}
      />
    </article>
  );
}

export default SharedNoteView;
