import { z } from "zod";

export const passwordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required"),

    newPassword: z
      .string()
      .min(
        8,
        "Password must be at least 8 characters"
      )
      .max(
        100,
        "Password cannot exceed 100 characters"
      ),

    confirmPassword: z.string(),
  })
  .refine(
    (data) =>
      data.newPassword === data.confirmPassword,
    {
      message: "Passwords do not match",
      path: ["confirmPassword"],
    }
  );

export default passwordSchema;