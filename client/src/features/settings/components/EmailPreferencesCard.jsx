import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

import {
  useConfirmEmailCode,
  useEmailPreferences,
  useSendEmailCode,
  useUpdateEmailPreferences,
} from "../hooks/useEmailPreferences";

/** Product updates only go to an address its owner has confirmed. */
function ConfirmEmail({ email }) {
  const [code, setCode] = useState("");
  const send = useSendEmailCode();
  const confirm = useConfirmEmailCode();

  const submit = (event) => {
    event.preventDefault();
    confirm.mutate(code);
  };

  return (
    <section className="max-w-md space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
      <h3 className="font-semibold">Confirm your email</h3>
      <p>
        We&apos;ll send a 6-digit code to{" "}
        <strong className="break-all">{email}</strong>. Product updates start
        once it&apos;s confirmed.
      </p>
      <Button
        size="lg"
        variant="outline"
        disabled={send.isPending}
        onClick={() => send.mutate()}
      >
        {send.isPending ? "Sending..." : send.isSuccess ? "Send a new code" : "Send code"}
      </Button>
      <form onSubmit={submit} className="flex gap-2">
        <Input
          aria-label="6-digit code"
          placeholder="6-digit code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <Button type="submit" disabled={confirm.isPending}>
          Confirm
        </Button>
      </form>
    </section>
  );
}

function EmailPreferencesCard() {
  const { data, isLoading, isError, refetch } = useEmailPreferences();
  const update = useUpdateEmailPreferences();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Email preferences</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading && <p role="status">Loading...</p>}
        {isError && (
          <p role="alert" className="text-red-600">
            Failed to load your email preferences.{" "}
            <button type="button" className="underline" onClick={() => refetch()}>
              Try again
            </button>
          </p>
        )}
        {data && (
          <>
            {/* New wording? Change CONSENT_VERSION in emailPreference.service.js too */}
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={
                  update.isPending
                    ? update.variables.productUpdates
                    : data.productUpdates
                }
                disabled={update.isPending}
                onChange={(event) =>
                  update.mutate({ productUpdates: event.target.checked })
                }
                className="mt-1 size-4 shrink-0 accent-indigo-600"
              />
              <span>
                <span className="font-medium">
                  Email me product updates from Daily Routine
                </span>
                <span className="block text-sm text-slate-500">
                  News about features and improvements. You can stop at any time
                  here or in every email. Password and savings emails aren&apos;t
                  affected.
                </span>
              </span>
            </label>
            {data.productUpdates && data.suppressed && (
              <p role="status" className="text-sm text-amber-800">
                We stopped sending product updates to this address because an
                email was returned or marked as spam.
              </p>
            )}
            {data.productUpdates && !data.emailVerified && !data.suppressed && (
              <ConfirmEmail email={data.email} />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default EmailPreferencesCard;
