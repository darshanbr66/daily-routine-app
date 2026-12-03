import { useState } from "react";
import { AlertTriangle, Eye, EyeOff, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RichContent from "@/components/common/RichContent";
import RichTextEditor from "@/components/common/LazyRichTextEditor";
import { MAX_NOTE_CONTENT_LENGTH } from "@/lib/richText";

import { updateSharedNote } from "../../api/share.api";

import { dateTimeLabel } from "./activityFormat";

// Must match the server's limits
const MAX_TITLE_LENGTH = 150;

const apiError = (error, fallback) =>
  error.response?.data?.message || fallback;

const accessChanged = (error) =>
  [401, 403, 404, 410].includes(error.response?.status);

/**
 * Someone saved a newer version while this one was being edited.
 * Nothing is overwritten unless the user explicitly chooses to.
 */
function ConflictPanel({ conflict, onLoadLatest, onOverwrite, saving }) {
  const [showLatest, setShowLatest] = useState(false);
  const { latest } = conflict;

  return (
    <div
      role="alert"
      className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900"
    >
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-semibold">
            {latest.editedBy || "Someone"} saved a newer version
            {latest.updatedAt ? ` at ${dateTimeLabel(latest.updatedAt)}` : ""}.
          </p>
          <p className="text-sm text-amber-800">
            Your changes have not been saved and are still in the editor
            below. Review the latest version, then load it or keep your
            draft.
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2 pl-8">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="bg-white"
          onClick={() => setShowLatest((v) => !v)}
        >
          {showLatest ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          {showLatest ? "Hide latest" : "Review latest"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="bg-white"
          onClick={onLoadLatest}
          disabled={saving}
        >
          <RotateCcw className="h-4 w-4" />
          Load latest (discard my edits)
        </Button>
        <Button
          type="button"
          size="sm"
          className="bg-amber-600 text-white hover:bg-amber-700"
          onClick={onOverwrite}
          disabled={saving}
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Save mine as the newest version
        </Button>
      </div>

      {showLatest && (
        <div className="mt-3 ml-8 max-h-80 overflow-y-auto rounded-lg border border-amber-200 bg-white p-4 text-slate-900">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Latest saved · version {latest.revision}
          </p>
          <h3 className="mb-2 break-words text-base font-semibold">
            {latest.title}
          </h3>
          <RichContent content={latest.content} className="text-sm" />
        </div>
      )}
    </div>
  );
}

/**
 * Edit title and content of a shared note.
 * Sends the revision the edit started from; if someone saved in between
 * the server answers 409 and the draft is kept for review.
 */
function EditNoteForm({ token, note, onSaved, onCancel, onAccessLost }) {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content || "");
  const [baseRevision, setBaseRevision] = useState(note.revision ?? 0);
  // Remount the editor when its value is replaced from outside
  const [editorKey, setEditorKey] = useState(0);
  const [conflict, setConflict] = useState(null);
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

  const save = async (revision) => {
    if (titleError || contentError) return;

    setSaving(true);
    try {
      const res = await updateSharedNote({
        token,
        title,
        content,
        baseRevision: revision,
      });
      setConflict(null);
      onSaved(res);
      toast.success("Note saved.");
    } catch (error) {
      if (error.response?.status === 409 && error.response.data?.latest) {
        setConflict(error.response.data);
        return;
      }

      toast.error(apiError(error, "Failed to save the note."));
      if (accessChanged(error)) {
        onCancel();
        onAccessLost();
      }
    } finally {
      setSaving(false);
    }
  };

  const loadLatest = () => {
    const { latest } = conflict;
    setTitle(latest.title);
    setContent(latest.content || "");
    setBaseRevision(latest.revision);
    setEditorKey((k) => k + 1);
    setConflict(null);
  };

  // Explicit choice: save the draft on top of the latest version. The
  // version it replaces stays in the history.
  const overwrite = () => {
    const revision = conflict.latest.revision;
    setBaseRevision(revision);
    save(revision);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save(baseRevision);
      }}
      className="min-w-0 space-y-4"
    >
      {conflict && (
        <ConflictPanel
          conflict={conflict}
          saving={saving}
          onLoadLatest={loadLatest}
          onOverwrite={overwrite}
        />
      )}

      <div>
        <label
          htmlFor="shared-note-title"
          className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-500"
        >
          Title
        </label>
        <Input
          id="shared-note-title"
          value={title}
          maxLength={MAX_TITLE_LENGTH}
          onChange={(e) => setTitle(e.target.value)}
          className="h-11 bg-white text-lg font-semibold text-slate-900"
        />
        {titleError && (
          <p className="mt-1 text-xs text-red-600">{titleError}</p>
        )}
      </div>

      <div>
        <RichTextEditor
          key={editorKey}
          value={content}
          onChange={setContent}
          invalid={Boolean(contentError)}
          placeholder="Write your note..."
        />
        {contentError && (
          <p className="mt-1 text-xs text-red-600">{contentError}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
        <p className="text-xs text-slate-500">
          Editing version {baseRevision}. Everyone with access sees your
          changes after you save.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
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
      </div>
    </form>
  );
}

export default EditNoteForm;
