import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import AuthLayout from "@/features/auth/components/AuthLayout";
import { unsubscribe } from "@/features/settings/api/emailPreferences.api";

/**
 * Behind the Unsubscribe link of announcements; needs no sign-in. The token
 * comes after the # and is taken out of the address bar at once. Nothing
 * changes until the button is used: mail scanners open links too.
 */
function UnsubscribePage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const mutation = useMutation({ mutationFn: () => unsubscribe(token) });

  useEffect(() => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  return (
    <AuthLayout>
      <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-2xl font-bold text-slate-900">
          {mutation.isSuccess ? "You're unsubscribed" : "Unsubscribe from product updates"}
        </h2>
        {!token ? (
          <p className="text-slate-600">
            Open this page with the Unsubscribe link in a product update, or
            change it in Settings.
          </p>
        ) : mutation.isSuccess ? (
          <p role="status" className="text-slate-600">
            You won&apos;t get product updates any more. You can turn them on
            again in Settings.
          </p>
        ) : (
          <>
            <p className="text-slate-600">
              You&apos;ll still get emails you ask for, such as password resets
              and savings reminders.
            </p>
            {mutation.isError && (
              <p role="alert" className="text-red-600">
                That didn&apos;t work. Please try again.
              </p>
            )}
            <Button
              size="lg"
              className="w-full"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? "Please wait..." : "Unsubscribe"}
            </Button>
          </>
        )}
        <Link
          to="/dashboard/settings"
          className="inline-block text-sm font-medium text-indigo-600 underline"
        >
          Open Settings
        </Link>
      </div>
    </AuthLayout>
  );
}

export default UnsubscribePage;
