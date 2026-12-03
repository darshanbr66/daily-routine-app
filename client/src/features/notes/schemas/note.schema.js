import { z } from "zod";

import { MAX_NOTE_CONTENT_LENGTH } from "@/lib/richText";

export const noteSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required.")
    .max(150, "Title cannot exceed 150 characters."),

  content: z
    .string()
    .trim()
    // Content is formatted HTML; the limit is on its stored size
    .max(
      MAX_NOTE_CONTENT_LENGTH,
      "This note is too long. Split it into smaller notes."
    )
    .optional(),

  category: z.enum([
    "personal",
    "work",
    "study",
    "ideas",
    "other",
  ]),

  color: z
    .string()
    .min(1, "Color is required."),

  isPinned: z.boolean(),
});

export default noteSchema;