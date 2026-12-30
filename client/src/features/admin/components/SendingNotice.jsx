import { useSendingStatus } from "../hooks/useAnnouncements";

/** Says why nothing can be sent yet; nothing when sending works. */
function SendingNotice() {
  const { data } = useSendingStatus();
  if (!data || data.enabled) return null;
  return (
    <p
      role="status"
      className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <strong>{data.reason}</strong> You can write and preview
      announcements in the meantime.
    </p>
  );
}

export default SendingNotice;
