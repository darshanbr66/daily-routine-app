import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { useDebounce } from "@/hooks/useDebounce";

import NotesToolbar from "../components/NotesToolbar";
import NotesGrid from "../components/NotesGrid";
import NoteDialog from "../components/NoteDialog";
import DeleteNoteDialog from "../components/DeleteNoteDialog";
import NotesSkeleton from "../components/NotesSkeleton";
import ShareNoteDialog from "@/features/shares/components/ShareNoteDialog";

import { useNotes } from "../hooks/useNotes";
import { useCreateNote } from "../hooks/useCreateNote";
import { useUpdateNote } from "../hooks/useUpdateNote";
import { uploadPendingFiles } from "../hooks/useNoteAttachments";

function NotesPage() {
  const [dialogOpen, setDialogOpen] =
    useState(false);

  const [deleteDialogOpen, setDeleteDialogOpen] =
    useState(false);

  const [editingNote, setEditingNote] =
    useState(null);

  const [isUploadingFiles, setIsUploadingFiles] =
    useState(false);

  const [sharingNote, setSharingNote] =
    useState(null);

  // Someone saved a newer title/content while this note was open:
  // { latest, formData } (the user's unsaved form is kept)
  const [conflict, setConflict] =
    useState(null);

  const queryClient = useQueryClient();

  const [searchParams, setSearchParams] =
    useSearchParams();

  const search =
    searchParams.get("search") || "";

  const debouncedSearch =
    useDebounce(search, 300);

  const category =
    searchParams.get("category") || "";

  const pinnedFilter =
    searchParams.get("isPinned") || "";

  const updateFilters = (updates) => {
    const params =
      new URLSearchParams(searchParams);

    Object.entries(updates).forEach(
      ([key, value]) => {
        if (!value) {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      }
    );

    setSearchParams(params);
  };

  const clearFilters = () => {
    setSearchParams({});
  };

  const {
    data,
    isLoading,
    isError,
  } = useNotes({
    search: debouncedSearch,
    category,
    isPinned: pinnedFilter,
  });

  const createNoteMutation =
    useCreateNote();

  const updateNoteMutation =
    useUpdateNote();

  const notes = data?.data ?? [];

  const resetState = () => {
    setDialogOpen(false);
    setDeleteDialogOpen(false);
    setEditingNote(null);
    setConflict(null);
  };

  const saveEdit = (formData, baseRevision) => {
    updateNoteMutation.mutate(
      {
        id: editingNote._id,
        // The revision this edit started from; the server refuses to
        // overwrite a newer one (409)
        data: { ...formData, baseRevision },
      },
      {
        onSuccess: resetState,
        onError: (error) => {
          const latest = error.response?.data?.latest;
          if (error.response?.status === 409 && latest) {
            setConflict({ latest, formData });
          }
        },
      }
    );
  };

  // Discard the unsaved form and continue from the latest saved text
  const loadLatest = () => {
    const { latest } = conflict;
    setEditingNote((note) => ({
      ...note,
      title: latest.title,
      content: latest.content,
      revision: latest.revision,
    }));
    setConflict(null);
  };

  // Explicit choice: save the form on top of the latest version (the
  // replaced version stays in the note's history)
  const overwriteLatest = () => {
    saveEdit(conflict.formData, conflict.latest.revision);
  };

  const handleCreate = () => {
    setEditingNote(null);
    setDialogOpen(true);
  };

  const handleEdit = (note) => {
    setEditingNote(note);
    setDialogOpen(true);
  };

  const handleSubmit = (
    formData,
    pendingFiles = []
  ) => {
    if (editingNote) {
      saveEdit(formData, editingNote.revision ?? 0);
      return;
    }

    createNoteMutation.mutate(formData, {
      onSuccess: async (response) => {
        const newNoteId = response?.data?._id;

        if (newNoteId && pendingFiles.length) {
          setIsUploadingFiles(true);

          try {
            await uploadPendingFiles(
              newNoteId,
              pendingFiles
            );
          } finally {
            setIsUploadingFiles(false);

            queryClient.invalidateQueries({
              queryKey: ["notes"],
            });
          }
        }

        resetState();
      },
    });
  };

  if (isLoading && !data) {
    return <NotesSkeleton />;
  }

  if (isError) {
    return (
      <div className="p-8 text-center text-red-500">
        Failed to load notes.
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6">
        <div>
          <h1 className="text-4xl font-bold">
            Notes
          </h1>

          <p className="mt-2 text-slate-500">
            Organize your ideas and
            important notes.
          </p>
        </div>

        <NotesToolbar
          search={search}
          onSearchChange={(value) =>
            updateFilters({
              search: value,
            })
          }

          category={category}
          onCategoryChange={(value) =>
            updateFilters({
              category: value,
            })
          }

          pinnedFilter={pinnedFilter}
          onPinnedFilterChange={(
            value
          ) =>
            updateFilters({
              isPinned: value,
            })
          }

          onCreateNote={handleCreate}
          onClearFilters={clearFilters}
        />

        <NotesGrid
          notes={notes}
          onNoteClick={handleEdit}
        />
      </div>

      <NoteDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);

          if (!open) {
            setEditingNote(null);
            setConflict(null);
          }
        }}
        initialData={editingNote}
        conflict={conflict?.latest ?? null}
        onLoadLatest={loadLatest}
        onOverwrite={overwriteLatest}
        onSubmit={handleSubmit}
        onDelete={() => {
          setDialogOpen(false);
          setDeleteDialogOpen(true);
        }}
        onShare={() => {
          setSharingNote(editingNote);
          setDialogOpen(false);
          setEditingNote(null);
        }}
        isLoading={
          createNoteMutation.isPending ||
          updateNoteMutation.isPending ||
          isUploadingFiles
        }
      />

      <ShareNoteDialog
        open={Boolean(sharingNote)}
        onOpenChange={(open) => {
          if (!open) setSharingNote(null);
        }}
        note={sharingNote}
      />

      <DeleteNoteDialog
        open={deleteDialogOpen}
        onOpenChange={
          setDeleteDialogOpen
        }
        note={editingNote}
        onDeleted={resetState}
      />
    </>
  );
}

export default NotesPage;