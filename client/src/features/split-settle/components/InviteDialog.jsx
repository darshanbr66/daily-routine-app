import { useEffect, useState } from "react";
import { FaCopy, FaLink, FaShareAlt } from "react-icons/fa";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import LoadingButton from "@/components/common/LoadingButton";

import { useCreateInvite, useRevokeInvites } from "../hooks/useSplitGroups";

/**
 * Invite link for a placeholder (owner/admin). The link is shown once:
 * the server keeps only a hash. Creating a new link revokes the old one.
 */
function InviteDialog({ open, onOpenChange, groupId, member }) {
  const [invite, setInvite] = useState(null);
  const create = useCreateInvite();
  const revoke = useRevokeInvites();

  useEffect(() => {
    if (!open) setInvite(null);
  }, [open]);

  if (!member) return null;
  const url = invite ? `${window.location.origin}${invite.path}` : "";
  const expires = invite ? new Date(invite.expiresAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";

  const generate = () =>
    create.mutate({ groupId, memberId: member.id }, { onSuccess: (result) => setInvite(result) });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy. Select the link and copy it.");
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title: "Join my group", text: `Join our group on Daily Routine as ${member.displayName}`, url });
    } catch {
      // cancelled or unsupported: nothing to do
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Invite {member.displayName}</DialogTitle>
          <DialogDescription>
            Whoever opens this link and signs in takes over this placeholder, with everything already recorded for it.
            Send it only to {member.displayName}.
          </DialogDescription>
        </DialogHeader>

        {invite ? (
          <div className="space-y-3">
            <input
              readOnly
              value={url}
              onFocus={(e) => e.target.select()}
              aria-label="Invite link"
              className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 font-mono text-xs"
            />
            <p className="text-xs text-slate-500">Works once. Expires on {expires}. It won't be shown again.</p>
            <div className="grid grid-cols-2 gap-2">
              <LoadingButton variant="secondary" className="min-h-11" onClick={copy}>
                <FaCopy aria-hidden="true" /> Copy
              </LoadingButton>
              {typeof navigator !== "undefined" && typeof navigator.share === "function" ? (
                <LoadingButton className="min-h-11" onClick={share}>
                  <FaShareAlt aria-hidden="true" /> Share
                </LoadingButton>
              ) : (
                <LoadingButton variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)}>
                  Done
                </LoadingButton>
              )}
            </div>
          </div>
        ) : (
          <LoadingButton className="min-h-11 w-full" loading={create.isPending} onClick={generate}>
            <FaLink aria-hidden="true" /> Create invite link
          </LoadingButton>
        )}

        <button
          type="button"
          className="mt-1 text-left text-sm font-medium text-red-600 hover:underline disabled:opacity-50"
          disabled={revoke.isPending}
          onClick={() => revoke.mutate({ groupId, memberId: member.id }, { onSuccess: () => setInvite(null) })}
        >
          Revoke existing invite links
        </button>
      </DialogContent>
    </Dialog>
  );
}

export default InviteDialog;
