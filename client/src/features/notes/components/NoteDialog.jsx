import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Share2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
      <DialogContent className="w-[calc(100%-2rem)] max-w-lg max-h-[90vh] overflow-x-hidden overflow-y-auto">
        <DialogHeader>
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
          className="min-w-0 space-y-4"
        >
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
            <Textarea
              rows={8}
              className="w-full min-w-0 max-w-full max-h-[40vh] overflow-x-hidden overflow-y-auto"
              placeholder="Write your note..."
              wrap="soft"
              {...register("content")}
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

          {/* Footer */}

          <div className="flex items-center justify-between pt-2">
            <div className="flex gap-2">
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

            <div className="flex gap-2">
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