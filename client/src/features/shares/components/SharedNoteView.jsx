import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import {
  Info,
  Link2Off,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RichContent from "@/components/common/RichContent";
import { noteSurfaceStyle } from "@/lib/noteColors";
import { cn } from "@/lib/utils";

import {
  getPublicShare,
  requestShareCode,
  setViewerToken,
  verifyShareCode,
} from "../api/share.api";
import {
  useRefreshHistory,
  useShareActivity,
} from "../hooks/useNoteHistory";

import ActivityPanel from "./note/ActivityPanel";
import EditNoteForm from "./note/EditNoteForm";
import PeopleCard from "./note/PeopleCard";
import SharedAttachments from "./note/SharedAttachments";
import SharedNoteHeader from "./note/SharedNoteHeader";
import VersionHistoryDialog from "./note/VersionHistoryDialog";

/* ---------------------------- Status card ---------------------------- */

function StatusCard({ icon: Icon, title, children }) {
  return (
    <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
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

/* ------------------------------ Notices ------------------------------ */

function Notice({ tone = "info", icon: Icon = Info, children, action }) {
  const tones = {
    info: "border-indigo-200 bg-indigo-50 text-indigo-900",
    warning: "border-amber-200 bg-amber-50 text-amber-900",
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-3 text-sm",
        tones[tone]
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

function AccessNotices({ share }) {
  if (share.anonymousEditor) {
    return (
      <Notice icon={Info}>
        Anyone with this link can edit this note. Your changes are saved
        for everyone and appear in the note's history as{" "}
        <strong>Shared-link editor</strong>. When you save, your device
        type, operating system, browser and IP address are recorded for
        the note's owner (the IP is deleted after 30 days and never shown
        in the app).
      </Notice>
    );
  }

  if (share.legacyPublicEdit) {
    return (
      <Notice tone="warning" icon={ShieldAlert}>
        Editing is turned off for this link: links that anyone can open are
        view-only. To let people edit, open this note's share settings and
        choose <strong>Only people I add</strong>, then pick editors from
        the people search.
      </Notice>
    );
  }

  if (share.editHint === "sign_in") {
    return (
      <Notice
        action={
          <Button asChild size="sm" variant="outline" className="bg-white">
            <Link to="/login">Sign in</Link>
          </Button>
        }
      >
        {share.ownerName} added editors to this note. Sign in with the
        account they added to make changes.
      </Notice>
    );
  }

  if (share.editHint === "not_linked") {
    return (
      <Notice>
        You can view this note. To edit it, ask {share.ownerName} to add you
        as an editor by picking your account in the people search.
      </Notice>
    );
  }

  return null;
}

/* ----------------------------- Main view ----------------------------- */

function SharedNoteView({ token }) {
  const queryClient = useQueryClient();
  const refreshHistory = useRefreshHistory(token);

  const { initialized, user } = useSelector((state) => state.auth);
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState({ open: false, initial: null });

  const queryKey = ["publicShare", token, user?.email ?? null];

  // Wait for session restore so app users are recognised
  const { data, error, isLoading, isFetching } = useQuery({
    queryKey,
    queryFn: () => getPublicShare(token),
    enabled: Boolean(token) && initialized,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const share = data?.data;
  const note = share?.note;
  const collaborate = Boolean(share?.canViewActivity);

  // Shares the activity panel's query: tells us when someone else saved
  const activity = useShareActivity(token, collaborate);
  const newer = useMemo(() => {
    const items = activity.data?.pages?.[0]?.items ?? [];
    return items.find(
      (a) =>
        Number.isInteger(a.toRevision) &&
        note &&
        a.toRevision > (note.revision ?? 0)
    );
  }, [activity.data, note]);

  // Every change returns the same payload as a fresh load
  const handleShareUpdated = (response) => {
    queryClient.setQueryData(queryKey, response);
    refreshHistory();
  };

  // A failed change may mean access changed (downgraded / stopped / expired)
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

  if (!note) return null;

  const openHistory = (initial = null) => setHistory({ open: true, initial });

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-4">
      <AccessNotices share={share} />

      {newer && !editing && (
        <Notice
          action={
            <Button
              size="sm"
              variant="outline"
              className="bg-white"
              disabled={isFetching}
              onClick={refresh}
            >
              <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
              Show latest
            </Button>
          }
        >
          {newer.actor.isYou ? "You" : newer.actor.name} saved a newer
          version of this note.
        </Notice>
      )}

      <div
        className={cn(
          "min-w-0",
          collaborate
            ? "grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]"
            : "mx-auto max-w-3xl"
        )}
      >
        <div className="min-w-0 space-y-5">
          <SharedNoteHeader
            share={share}
            editing={editing}
            onEdit={() => setEditing(true)}
            onHistory={() => openHistory()}
          />

          {editing && share.canEdit ? (
            <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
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
            </div>
          ) : (
            <article
              className="min-w-0 rounded-2xl border border-[color:var(--note-border)] shadow-sm"
              // User's colour as background; readable text colours on top
              style={noteSurfaceStyle(note.color)}
            >
              <div className="mx-auto max-w-[72ch] px-5 py-7 sm:px-10 sm:py-10">
                <RichContent
                  content={note.content}
                  background={note.color}
                  className="text-[15px] leading-7 sm:text-base sm:leading-[1.8]"
                  emptyText="This note is empty."
                />
              </div>
            </article>
          )}

          <SharedAttachments
            token={token}
            share={share}
            onShareUpdated={handleShareUpdated}
            onAccessLost={refresh}
          />

          {!collaborate && (
            <PeopleCard
              collaborators={share.collaborators}
              others={share.otherCollaborators}
            />
          )}
        </div>

        {collaborate && (
          <aside className="min-w-0 space-y-5 lg:sticky lg:top-4">
            <PeopleCard
              collaborators={share.collaborators}
              others={share.otherCollaborators}
            />
            <ActivityPanel
              token={token}
              onViewChanges={({ from, to }) =>
                openHistory({ revision: to, compareWith: from })
              }
            />
          </aside>
        )}
      </div>

      {collaborate && (
        <VersionHistoryDialog
          open={history.open}
          onOpenChange={(open) =>
            setHistory((h) => ({ ...h, open }))
          }
          token={token}
          canRestore={share.canRestoreVersions}
          currentRevision={note.revision ?? 0}
          initial={history.initial}
          onRestored={(res) => {
            setEditing(false);
            handleShareUpdated(res);
          }}
        />
      )}
    </div>
  );
}

export default SharedNoteView;
