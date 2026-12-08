/**
 * Friendly messages for Split & Settle error codes (API §5). The server's
 * own message is used when it sent one; these cover network failures and
 * add the next step for the codes users can act on.
 */
const MESSAGES = Object.freeze({
  NOT_FOUND: "This group isn't available. It may have been deleted, or you're not a member.",
  READ_ONLY_FORMER_MEMBER: "You're no longer a member of this group, so you can only view it.",
  FORBIDDEN_ROLE: "Only the group owner or an admin can do that.",
  GROUP_LOCKED: "Balances are being verified. Changes are paused.",
  GROUP_ARCHIVED: "This group is archived. Unarchive it to make changes.",
  OWNER_MUST_TRANSFER: "Transfer ownership to another member before leaving.",
  MEMBER_HAS_BALANCE: "Balances must be settled to exactly ₹0.00 first.",
  MEMBER_HAS_PENDING_SETTLEMENTS: "A pending settlement must be resolved first.",
  INVITE_NOT_FOUND: "This invite link is not valid. It may have expired, been used or been revoked.",
  ALREADY_MEMBER: "You're already part of this group.",
  TRANSACTIONS_UNAVAILABLE: "Split & Settle is temporarily unavailable. Please try again later.",
  TRY_AGAIN: "The group is busy. Please try again.",
  RATE_LIMITED: "Too many changes. Please wait a moment.",
  // Phase 3
  EXPENSE_CONFLICT: "Someone changed this expense while you were editing.",
  EXPENSE_DELETED: "This expense was deleted. Restore it first.",
  EXPENSE_NOT_DELETED: "This expense isn't deleted.",
  MEMBER_INACTIVE: "Someone in this expense has left the group, so their amounts can't change.",
  IDEMPOTENCY_KEY_REUSED: "This change was already saved. Close and reopen to make another one.",
  RECEIPT_TOO_LARGE: "Receipts can be at most 5 MB.",
  RECEIPT_LIMIT_REACHED: "An expense can have at most 5 receipts.",
  RECEIPT_QUOTA_EXCEEDED: "You've reached your 100 MB receipt storage limit.",
  UNSUPPORTED_IMAGE_FORMAT: "HEIC photos aren't supported yet. Upload JPEG, PNG or WebP.",
  UNSUPPORTED_FILE_TYPE: "Only JPEG, PNG or WebP images are supported.",
  RECEIPT_UNREADABLE: "This image couldn't be read safely, so it wasn't saved.",
  IMAGE_TOO_LARGE: "This image has too many pixels. Upload a smaller photo or a screenshot.",
  RECEIPT_UPLOADS_DISABLED: "Receipt uploads aren't available yet.",
});

export const errorCode = (error) =>
  (error && error.response && error.response.data && error.response.data.code) || null;

export const errorMessage = (error, fallback = "Something went wrong. Please try again.") => {
  if (!error) return fallback;
  if (!error.response) return "You're offline or the server can't be reached. Nothing was changed.";
  const data = error.response.data || {};
  if (data.code === "VALIDATION_ERROR" && data.details && Array.isArray(data.details.fields) && data.details.fields[0]) {
    return data.details.fields[0].message;
  }
  return data.message || MESSAGES[data.code] || fallback;
};

export const defaultMessageFor = (code) => MESSAGES[code] || null;
