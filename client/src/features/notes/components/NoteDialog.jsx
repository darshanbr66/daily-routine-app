import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertTriangle, Share2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { Input } from "@/components/ui/input";
import RichTextEditor from "@/components/common/LazyRichTextEditor";
import { Button } from "@/components/ui/button";

import { noteSchema } from "../schemas/note.schema";

import NoteAttachments from "./NoteAttachments";

function NoteDialog({
  open,
  onOpenChange,
  initialData = null,
  onSubmit,
  onDelete,
  onShare,
  isLoading = false,
  conflict = null,
  onLoadLatest,
  onOverwrite,
}) {
  const isEditing = Boolean(initialData);

  // Files chosen while creating a note (uploaded after create)
  const [pendingFiles, setPendingFiles] =
    useState([]);

  useEffect(() => {
    setPendingFiles([]);
  }, [open, initialData]);

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(noteSchema),
    defaultValues: {
      title: "",
      content: "",
      category: "personal",
      color: "#FFFFFF",
      isPinned: false,
    },
  });

  useEffect(() => {
    if (initialData) {
      reset({
        title: initialData.title ?? "",
        content: initialData.content ?? "",
        category:
          initialData.category ?? "personal",
        color:
          initialData.color ?? "#FFFFFF",
        isPinned:
          initialData.isPinned ?? false,
      });

      return;
    }

    reset({
      title: "",
      content: "",
      category: "personal",
      color: "#FFFFFF",
      isPinned: false,
    });
  }, [initialData, reset]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
    >
      {/*
        Header and footer stay put; only the body scrolls.
        sm:max-w-lg is needed to override the base sm:max-w-sm.
      */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="shrink-0 border-b px-4 py-3 pr-12">
          <DialogTitle>
            {isEditing
              ? "Edit Note"
              : "Create Note"}
          </DialogTitle>
        </DialogHeader>

        <form
          onSubmit={handleSubmit((data) =>
            onSubmit(data, pendingFiles)
          )}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 py-4">
          {/* Edit conflict */}

          {conflict && (
            <div
              role="alert"
              className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
            >
              <p className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                {conflict.editedBy || "Someone"} saved a newer version of
                this note. Your changes were not saved.
              </p>
              <p className="mt-1 pl-6 text-amber-800">
                Latest title: <strong>{conflict.title}</strong>
              </p>
              <div className="mt-2 flex flex-wrap gap-2 pl-6">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="bg-white"
                  onClick={onLoadLatest}
                >
                  Load latest (discard my edits)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-amber-600 text-white hover:bg-amber-700"
                  onClick={onOverwrite}
                  disabled={isLoading}
                >
                  Save mine as the newest version
                </Button>
              </div>
            </div>
          )}

          {/* Title */}

          <div className="min-w-0">
            <Input
              placeholder="Title"
              className="w-full min-w-0"
              {...register("title")}
            />

            {errors.title && (
              <p className="mt-1 text-sm text-red-500">
                {errors.title.message}
              </p>
            )}
          </div>

          {/* Content */}

          <div className="min-w-0">
            <Controller
              name="content"
              control={control}
              render={({ field }) => (
                <RichTextEditor
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  invalid={Boolean(errors.content)}
                  placeholder="Write your note..."
                  // dialog body has py-4; pin the toolbar to its top edge
                  toolbarClassName="-top-4"
                />
              )}
            />

            {errors.content && (
              <p className="mt-1 text-sm text-red-500">
                {errors.content.message}
              </p>
            )}
          </div>

          {/* Category */}

          <select
            className="h-10 w-full min-w-0 rounded-md border px-3"
            {...register("category")}
          >
            <option value="personal">
              Personal
            </option>

            <option value="work">
              Work
            </option>

            <option value="study">
              Study
            </option>

            <option value="ideas">
              Ideas
            </option>

            <option value="other">
              Other
            </option>
          </select>

          {/* Color */}

          <div className="flex items-center gap-3">
            <label className="text-sm font-medium">
              Color
            </label>

            <Input
              type="color"
              className="h-10 w-20 p-1"
              {...register("color")}
            />
          </div>

          {/* Pin */}

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              {...register("isPinned")}
            />

            Pin this note
          </label>

          {/* Attachments */}

          <NoteAttachments
            noteId={initialData?._id ?? null}
            attachments={initialData?.attachments}
            pendingFiles={pendingFiles}
            onPendingFilesChange={setPendingFiles}
          />

          </div>

          {/* Footer */}

          <div className="flex shrink-0 flex-col-reverse gap-2 border-t bg-muted/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-2">
              {isEditing && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={onDelete}
                >
                  Delete
                </Button>
              )}

              {isEditing && onShare && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onShare}
                >
                  <Share2 className="h-4 w-4" />
                  Share
                </Button>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  onOpenChange(false)
                }
              >
                Cancel
              </Button>

              <Button
                type="submit"
                disabled={isLoading}
              >
                {isEditing
                  ? "Update Note"
                  : "Create Note"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default NoteDialog;