import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { passwordSchema } from "../schemas/password.schema";
import { useChangePassword } from "../hooks/useChangePassword";

import PasswordInput from "@/features/auth/components/PasswordInput";
import LoadingButton from "@/features/auth/components/LoadingButton";

function ChangePasswordForm() {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
  });

  const changePasswordMutation =
    useChangePassword();

  const onSubmit = (data) => {
    const {
      confirmPassword: _confirmPassword,
      ...passwordData
    } = data;

    changePasswordMutation.mutate(
      passwordData,
      {
        onSuccess: () => {
          reset();
        },
      }
    );
  };

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="space-y-5"
    >
      <PasswordInput
        label="Current Password"
        placeholder="Enter your current password"
        registration={register(
          "currentPassword"
        )}
        error={errors.currentPassword}
      />

      <PasswordInput
        label="New Password"
        placeholder="Enter your new password"
        registration={register("newPassword")}
        error={errors.newPassword}
      />

      <PasswordInput
        label="Confirm New Password"
        placeholder="Confirm your new password"
        registration={register(
          "confirmPassword"
        )}
        error={errors.confirmPassword}
      />

      <LoadingButton
        type="submit"
        isLoading={
          changePasswordMutation.isPending
        }
        loadingText="Updating Password..."
      >
        Update Password
      </LoadingButton>
    </form>
  );
}

export default ChangePasswordForm;