import { z } from "zod";

export const profileSchema = z.object({
  firstName: z
    .string()
    .trim()
    .min(
      2,
      "First name must be at least 2 characters"
    )
    .max(
      50,
      "First name cannot exceed 50 characters"
    ),

  lastName: z
    .string()
    .trim()
    .min(
      2,
      "Last name must be at least 2 characters"
    )
    .max(
      50,
      "Last name cannot exceed 50 characters"
    ),
});

export default profileSchema;