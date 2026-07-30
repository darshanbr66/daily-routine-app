import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { profileSchema } from "../schemas/profile.schema";

function ProfileForm({
  defaultValues = {
    firstName: "",
    lastName: "",
    email: "",
  },
  onSubmit,
  isLoading = false,
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(profileSchema),
    defaultValues,
  });

  useEffect(() => {
    reset(defaultValues);
  }, [defaultValues, reset]);

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="space-y-6"
    >
      {/* First Name */}
      <div>
        <Label
          htmlFor="firstName"
          className="mb-2 block"
        >
          First Name
        </Label>

        <Input
          id="firstName"
          placeholder="Enter your first name"
          {...register("firstName")}
        />

        {errors.firstName && (
          <p className="mt-2 text-sm text-red-500">
            {errors.firstName.message}
          </p>
        )}
      </div>

      {/* Last Name */}
      <div>
        <Label
          htmlFor="lastName"
          className="mb-2 block"
        >
          Last Name
        </Label>

        <Input
          id="lastName"
          placeholder="Enter your last name"
          {...register("lastName")}
        />

        {errors.lastName && (
          <p className="mt-2 text-sm text-red-500">
            {errors.lastName.message}
          </p>
        )}
      </div>

      {/* Email */}
      <div>
        <Label
          htmlFor="email"
          className="mb-2 block"
        >
          Email
        </Label>

        <Input
          id="email"
          disabled
          {...register("email")}
        />
      </div>

      {/* Footer */}
      <div className="flex justify-end border-t pt-6">
        <Button
          type="submit"
          disabled={isLoading}
          className="min-w-40"
        >
          {isLoading
            ? "Saving..."
            : "Save Changes"}
        </Button>
      </div>
    </form>
  );
}

export default ProfileForm;