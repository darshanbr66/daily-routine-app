import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import AudiencePicker from "../components/AudiencePicker";
import BlockEditor from "../components/BlockEditor";
import ConfirmAction from "../components/ConfirmAction";
import EmailPreview from "../components/EmailPreview";
import ListMessage from "../components/ListMessage";
import ScheduleDialog from "../components/ScheduleDialog";
import SendingNotice from "../components/SendingNotice";
import {
  useAnnouncement,
  useAnnouncementAction,
  useDeleteAnnouncement,
  useSaveAnnouncement,
  useSendingStatus,
} from "../hooks/useAnnouncements";

const LIST = "/dashboard/admin/announcements";
const CARD = "space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm";

const EMPTY = {
  subject: "",
  preheader: "",
  blocks: [],
  audience: { type: "all", users: [] },
};

const toForm = ({ subject, preheader, blocks, audience }) => ({
  subject,
  preheader,
  audience,
  blocks: blocks.map((block) => ({ ...block, id: crypto.randomUUID() })),
});

const toDraft = (form) => ({
  ...form,
  blocks: form.blocks.map(({ id: _id, ...block }) => block),
});

function EditorForm({ id, saved }) {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => toForm(saved));
  const [isChanged, setIsChanged] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [isScheduling, setIsScheduling] = useState(false);
  const { data: sending } = useSendingStatus();
  const save = useSaveAnnouncement();
  const action = useAnnouncementAction();
  const remove = useDeleteAnnouncement();
  const isBusy = save.isPending || action.isPending;

  useEffect(() => {
    if (!isChanged) return undefined;
    const warn = (event) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isChanged]);

  const change = (changes) => {
    setForm((current) => ({ ...current, ...changes }));
    setIsChanged(true);
    setShowPreview(false);
  };
  const changeBlocks = (update) => {
    setForm((current) => ({ ...current, blocks: update(current.blocks) }));
    setIsChanged(true);
    setShowPreview(false);
  };

  /** Saves what is on the page, then does something with the saved draft. */
  const withSaved = async (next) => {
    try {
      if (isChanged || !id) {
        const { _id } = await save.mutateAsync({ id, ...toDraft(form) });
        setIsChanged(false);
        // The first save gives it an address of its own
        if (!id) {
          toast.success("Draft saved");
          navigate(`${LIST}/${_id}/edit`, { replace: true });
          return;
        }
      }
      await next();
    } catch {
      // The mutation shows what went wrong
    }
  };

  const sendTest = () =>
    withSaved(async () => {
      await action.mutateAsync({ id, action: "test" });
      toast.success("Test email sent to your own address");
    });

  const schedule = async (scheduledAt) => {
    await action.mutateAsync({ id, action: "schedule", body: { scheduledAt } });
    toast.success(scheduledAt ? "Scheduled" : "It starts within 5 minutes");
    navigate(`${LIST}/${id}`);
  };

  const discard = async () => {
    await remove.mutateAsync(id);
    toast.success("Draft deleted");
    navigate(LIST);
  };

  return (
    <div className="space-y-6">
      <SendingNotice />

      <section className={CARD}>
        <label className="block space-y-1">
          <span className="font-medium text-slate-700">Subject</span>
          <Input
            maxLength={150}
            value={form.subject}
            onChange={(event) => change({ subject: event.target.value })}
          />
        </label>
        <label className="block space-y-1">
          <span className="font-medium text-slate-700">
            Preview line{" "}
            <span className="font-normal text-slate-500">
              (optional, shown after the subject in the inbox)
            </span>
          </span>
          <Input
            maxLength={200}
            value={form.preheader}
            onChange={(event) => change({ preheader: event.target.value })}
          />
        </label>
      </section>

      <section className={CARD}>
        <h2 className="text-lg font-semibold text-slate-900">Content</h2>
        <BlockEditor blocks={form.blocks} onChange={changeBlocks} />
      </section>

      <section className={CARD}>
        <AudiencePicker
          savedId={id}
          audience={form.audience}
          onChange={(audience) => change({ audience })}
        />
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="lg"
          variant="outline"
          disabled={isBusy || (Boolean(id) && !isChanged)}
          onClick={() => withSaved(() => toast.success("Draft saved"))}
        >
          {save.isPending ? "Saving..." : isChanged || !id ? "Save draft" : "Saved"}
        </Button>
        {id && (
          <>
            <Button
              size="lg"
              variant="outline"
              disabled={isBusy}
              onClick={() => withSaved(() => setShowPreview(true))}
            >
              Preview
            </Button>
            <Button
              size="lg"
              variant="outline"
              disabled={isBusy || !sending?.enabled}
              onClick={sendTest}
            >
              Send me a test
            </Button>
            <Button
              size="lg"
              className="bg-indigo-600 text-white hover:bg-indigo-700"
              disabled={isBusy || !sending?.enabled}
              onClick={() => withSaved(() => setIsScheduling(true))}
            >
              Send or schedule
            </Button>
            <ConfirmAction
              label="Delete draft"
              title="Delete this draft?"
              description="This can't be undone."
              destructive
              disabled={isBusy}
              onConfirm={discard}
            />
          </>
        )}
      </div>

      {showPreview && (
        <section className={CARD}>
          <h2 className="text-lg font-semibold text-slate-900">Preview</h2>
          <EmailPreview announcementId={id} />
        </section>
      )}

      <ScheduleDialog
        announcementId={id}
        open={isScheduling}
        onOpenChange={setIsScheduling}
        onSchedule={schedule}
      />
    </div>
  );
}

function AnnouncementEditorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, isError, refetch } = useAnnouncement(id);

  if (data && data.status !== "draft") {
    return <Navigate to={`${LIST}/${id}`} replace />;
  }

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
      <h1 className="text-3xl font-bold text-slate-900">
        {id ? "Edit announcement" : "New announcement"}
      </h1>
      {!id || data ? (
        // Its own form per draft; later refreshes don't replace what is typed
        <EditorForm key={id ?? "new"} id={id} saved={data ?? EMPTY} />
      ) : isError ? (
        <ListMessage error onRetry={refetch}>
          Failed to load this announcement.
        </ListMessage>
      ) : (
        <ListMessage>Loading the draft...</ListMessage>
      )}
    </div>
  );
}

export default AnnouncementEditorPage;
