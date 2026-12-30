import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Button } from "@/components/ui/button";
import AuthLayout from "@/features/auth/components/AuthLayout";

import { getEmailedCode } from "../api/savings.api";
import { copyText } from "../lib/copyText";

/**
 * Behind the Copy Code button of the confirmation email, which can't run
 * scripts itself. The address holds a ticket after the #, never the code,
 * and it is taken out of the address bar and history at once.
 */
function CopyCodePage() {
  const [ticket] = useState(() => window.location.hash.slice(1));
  const [result, setResult] = useState(null); // "copied", "failed" or null

  useEffect(() => {
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname
    );
  }, []);

  const { data: code, error, isLoading } = useQuery({
    queryKey: ["copy-code", ticket],
    queryFn: () => getEmailedCode(ticket),
    enabled: Boolean(ticket),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  const copy = async () => {
    setResult((await copyText(code)) ? "copied" : "failed");
  };

  return (
    <AuthLayout>
      <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-2xl font-bold text-slate-900">
          Your confirmation code
        </h2>

        {code ? (
          <>
            <p className="text-3xl font-bold tracking-[6px] text-indigo-600 select-all">
              {code}
            </p>
            <Button size="lg" className="w-full" autoFocus onClick={copy}>
              {result === "copied" ? "Copied" : "Copy Code"}
            </Button>
            <p aria-live="polite" className="text-sm text-slate-600">
              {result === "copied"
                ? "Now paste it under Reminder settings in Savings."
                : result === "failed"
                  ? "Copying isn't allowed here. Select the code above and copy it."
                  : "Copy it, then paste it under Reminder settings in Savings."}
            </p>
          </>
        ) : (
          <p role={isLoading ? "status" : "alert"} className="text-slate-600">
            {isLoading
              ? "Loading your code..."
              : ticket
                ? (error?.response?.data?.message ??
                  "Couldn't reach the server. Please open the link again.")
                : "Open this page with the Copy Code button in your email."}
          </p>
        )}

        <Link
          to="/dashboard/savings"
          className="inline-block text-sm font-medium text-indigo-600 underline"
        >
          Open Savings
        </Link>
      </div>
    </AuthLayout>
  );
}

export default CopyCodePage;
