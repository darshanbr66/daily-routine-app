import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import {
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Link2Off,
  Loader2,
  Lock,
  Mail,
  Paperclip,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import {
  fetchPublicAttachment,
  getPublicShare,
  requestShareCode,
  setViewerToken,
  verifyShareCode,
} from "../api/share.api";

const isPreviewable = (mimeType = "") =>
  mimeType.startsWith("image/") ||
  mimeType === "application/pdf" ||
  mimeType === "text/plain";

const formatFileSize = (bytes = 0) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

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

/* ----------------------------- Main view ----------------------------- */

function SharedNoteView({ token }) {
  const queryClient = useQueryClient();

  const { initialized, user } = useSelector((state) => state.auth);

  // Wait for session restore so app users are recognised
  const { data, error, isLoading } = useQuery({
    queryKey: ["publicShare", token, user?.email ?? null],
    queryFn: () => getPublicShare(token),
    enabled: Boolean(token) && initialized,
    retry: false,
    refetchOnWindowFocus: false,
  });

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
          onVerified={() =>
            queryClient.invalidateQueries({
              queryKey: ["publicShare", token],
            })
          }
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

  return (
    <article className="mx-auto max-w-3xl space-y-4">
      <p className="text-sm text-slate-500">
        {share.isOwner ? (
          "Preview of your shared note (read-only)"
        ) : (
          <>
            Shared by <strong className="text-slate-700">{share.ownerName}</strong>
          </>
        )}
        {share.expiresAt &&
          ` · available until ${new Date(share.expiresAt).toLocaleString()}`}
      </p>

      <div
        className="rounded-xl border p-6 shadow-sm"
        style={{ backgroundColor: note.color || "#FFFFFF" }}
      >
        <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
          <h1 className="min-w-0 break-words text-2xl font-bold text-slate-900">
            {note.title}
          </h1>
          <span className="rounded-full bg-white/70 px-2 py-1 text-xs font-medium capitalize text-slate-700">
            {note.category}
          </span>
        </div>

        <p className="whitespace-pre-wrap break-words text-slate-800">
          {note.content || (
            <span className="italic text-slate-500">No content</span>
          )}
        </p>

        <p className="mt-6 border-t pt-3 text-xs text-slate-500">
          Last updated {new Date(note.updatedAt).toLocaleString()}
        </p>
      </div>

      {note.attachments.length > 0 && (
        <section className="rounded-xl border bg-white p-4 shadow-sm">
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
            <Paperclip className="h-4 w-4" />
            Attachments ({note.attachments.length})
          </h2>

          <ul className="space-y-1.5">
            {note.attachments.map((attachment) => (
              <li
                key={attachment.fileId}
                className="flex min-w-0 items-center gap-2 rounded-md border px-3 py-2"
              >
                {attachment.mimeType?.startsWith("image/") ? (
                  <ImageIcon className="h-4 w-4 shrink-0 text-slate-500" />
                ) : (
                  <FileText className="h-4 w-4 shrink-0 text-slate-500" />
                )}

                <span
                  className="min-w-0 flex-1 truncate text-sm"
                  title={attachment.filename}
                >
                  {attachment.filename}
                </span>

                <span className="hidden shrink-0 text-xs text-slate-500 sm:inline">
                  {formatFileSize(attachment.size)}
                </span>

                {isPreviewable(attachment.mimeType) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    title="View"
                    onClick={() =>
                      openSharedAttachment(token, attachment, false)
                    }
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  title="Download"
                  onClick={() =>
                    openSharedAttachment(token, attachment, true)
                  }
                >
                  <Download className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

export default SharedNoteView;
