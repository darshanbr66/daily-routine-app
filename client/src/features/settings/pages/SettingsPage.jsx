import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

import ProfileForm from "../components/ProfileForm";
import ChangePasswordForm from "../components/ChangePasswordForm";
import EmailPreferencesCard from "../components/EmailPreferencesCard";

import { useProfile } from "../hooks/useProfile";
import { useUpdateProfile } from "../hooks/useUpdateProfile";

function SettingsPage() {
  const { data, isLoading, isError } =
    useProfile();

  const updateProfileMutation =
    useUpdateProfile();

  const profile = data?.data ?? {
    firstName: "",
    lastName: "",
    email: "",
  };

  const handleSubmit = (formData) => {
    updateProfileMutation.mutate(formData);
  };

  if (isLoading && !data) {
    return (
      <div className="p-8">
        Loading profile...
      </div>
    );
  }

  if (isError) {
    return (
      <div className="p-8 text-red-500">
        Failed to load profile.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-4xl font-bold">
          Settings
        </h1>

        <p className="mt-2 text-slate-500">
          Manage your account settings and
          security.
        </p>
      </div>

      {/* Profile */}
      <Card>
        <CardHeader>
          <CardTitle>
            Profile Information
          </CardTitle>
        </CardHeader>

        <CardContent>
          <ProfileForm
            defaultValues={profile}
            onSubmit={handleSubmit}
            isLoading={
              updateProfileMutation.isPending
            }
          />
        </CardContent>
      </Card>

      {/* Change Password */}
      <Card>
        <CardHeader>
          <CardTitle>
            Change Password
          </CardTitle>
        </CardHeader>

        <CardContent>
          <ChangePasswordForm />
        </CardContent>
      </Card>

      <EmailPreferencesCard />
    </div>
  );
}

export default SettingsPage;