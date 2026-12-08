import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { FaArchive, FaArrowLeft, FaCog, FaPlus, FaSignOutAlt, FaTrash, FaUndo, FaUserPlus } from "react-icons/fa";

import LoadingButton from "@/components/common/LoadingButton";
import { Skeleton } from "@/components/ui/skeleton";

import GroupAvatar from "../components/GroupAvatar";
import GroupStatusBanner from "../components/GroupStatusBanner";
import GroupFormSheet from "../components/GroupFormSheet";
import MemberList from "../components/MemberList";
import AddMemberSheet from "../components/AddMemberSheet";
import InviteDialog from "../components/InviteDialog";
import EditPlaceholderDialog from "../components/EditPlaceholderDialog";
import ConfirmActionDialog from "../components/ConfirmActionDialog";
import ExpenseList from "../components/ExpenseList";
import ExpenseSheet from "../components/ExpenseSheet";
import ExpenseDetailSheet from "../components/ExpenseDetailSheet";
import { useExpense } from "../hooks/useSplitExpenses";
import { headerBalance } from "../lib/expenseForm";
import {
  useAddMember,
  useArchiveGroup,
  useDeleteGroup,
  useGroup,
  useLeaveGroup,
  useRemoveMember,
  useTransferOwnership,
  useUnarchiveGroup,
  useUpdateGroup,
  useUpdateMember,
} from "../hooks/useSplitGroups";
import { errorCode, errorMessage } from "../lib/errors";
import { canAddExpense, groupActions } from "../lib/permissions";

/**
 * One group: header with the viewer's own balance (D7), status banners,
 * expenses (Phase 3), members and the actions the viewer may take.
 * Per-person balances and settlements arrive in Phases 4–5.
 */
function SplitGroupPage() {
  const { groupId } = useParams();
  const navigate = useNavigate();
  const { data: group, isLoading, isError, error, refetch } = useGroup(groupId);

  // one open dialog at a time: { type, member? }
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  // expenses: the selected one (detail) and the add/edit sheet
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null); // null | { expense?: view }
  const { data: selectedExpense } = useExpense(groupId, selected);

  const updateGroup = useUpdateGroup({ onDone: close });
  const archive = useArchiveGroup({ onDone: close });
  const unarchive = useUnarchiveGroup();
  const deleteGroup = useDeleteGroup({ onDone: () => navigate("/dashboard/split", { replace: true }) });
  const addMember = useAddMember({ onDone: close });
  const updateMember = useUpdateMember({ onDone: close });
  const removeMember = useRemoveMember({ onDone: close });
  const transfer = useTransferOwnership({ onDone: close });
  const leave = useLeaveGroup({ onDone: close });

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4" aria-busy="true">
        <Skeleton className="h-16 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (isError || !group) {
    const notFound = errorCode(error) === "NOT_FOUND";
    return (
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <BackLink />
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
          <p className="text-slate-700">{errorMessage(error, "Couldn't load this group.")}</p>
          {!notFound && (
            <button type="button" className="mt-3 min-h-11 font-semibold text-indigo-600 underline" onClick={() => refetch()}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const actions = groupActions(group);
  const balance = group.me ? headerBalance(group.me, group.currency) : null;
  const balanceTone = { owed: "text-emerald-700", owe: "text-amber-700", settled: "text-slate-500", verifying: "text-slate-500 italic" };
  const target = dialog && dialog.member;

  const onMemberAction = (type, member) => {
    if (type === "makeAdmin" || type === "makeMember") {
      updateMember.mutate({ groupId, memberId: member.id, body: { role: type === "makeAdmin" ? "admin" : "member" } });
      return;
    }
    setDialog({ type, member });
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 pb-24">
      <BackLink />

      <header className="flex items-center gap-4">
        <GroupAvatar group={group} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold text-slate-900">{group.type === "direct" ? "Two-person balance" : group.name}</h1>
          <p className="text-sm text-slate-500">
            {group.currency}
            {group.access === "active" && ` · ${group.members.filter((m) => m.status === "active").length} members`}
          </p>
          {balance && (
            <p className={`text-sm font-semibold ${balanceTone[balance.tone]}`} aria-live="polite">
              {balance.text}
            </p>
          )}
        </div>
        {actions.edit && (
          <button
            type="button"
            onClick={() => setDialog({ type: "settings" })}
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100"
            aria-label="Group settings"
          >
            <FaCog aria-hidden="true" />
          </button>
        )}
      </header>

      <GroupStatusBanner group={group} />

      <section className="space-y-3" aria-labelledby="split-expenses-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 id="split-expenses-heading" className="text-lg font-semibold text-slate-900">
            Expenses
          </h2>
          {canAddExpense(group) && (
            <LoadingButton className="min-h-11 px-4" onClick={() => setEditing({})}>
              <FaPlus aria-hidden="true" /> Add expense
            </LoadingButton>
          )}
        </div>
        <ExpenseList group={group} onOpen={setSelected} />
      </section>

      <section className="space-y-3" aria-labelledby="split-members-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 id="split-members-heading" className="text-lg font-semibold text-slate-900">
            Members
          </h2>
          {actions.addMembers && (
            <LoadingButton className="min-h-11 px-4" onClick={() => setDialog({ type: "add" })}>
              <FaUserPlus aria-hidden="true" /> Add
            </LoadingButton>
          )}
        </div>
        <MemberList group={group} onAction={onMemberAction} />
        {group.access === "active" && (
          <p className="text-xs text-slate-500">Members who leave keep read-only access to the expenses that involve them.</p>
        )}
      </section>

      {(actions.leave || actions.archive || actions.unarchive || actions.delete) && (
        <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
          {actions.unarchive && (
            <ActionRow icon={FaUndo} label="Unarchive group" onClick={() => unarchive.mutate({ groupId })} />
          )}
          {actions.archive && <ActionRow icon={FaArchive} label="Archive group" onClick={() => setDialog({ type: "archive" })} />}
          {actions.leave && <ActionRow icon={FaSignOutAlt} label="Leave group" danger onClick={() => setDialog({ type: "leave" })} />}
          {actions.delete && <ActionRow icon={FaTrash} label="Delete group" danger onClick={() => setDialog({ type: "delete" })} />}
        </section>
      )}

      {/* Sheets and dialogs */}
      {group.access === "active" && (
        <ExpenseSheet
          open={Boolean(editing)}
          onOpenChange={(open) => !open && setEditing(null)}
          group={group}
          expense={editing && editing.expense ? editing.expense : null}
        />
      )}
      <ExpenseDetailSheet
        open={Boolean(selected)}
        onOpenChange={(open) => !open && setSelected(null)}
        group={group}
        expense={selectedExpense || selected}
        onEdit={(expense) => {
          setSelected(null);
          setEditing({ expense });
        }}
      />
      <GroupFormSheet
        open={dialog?.type === "settings"}
        onOpenChange={(open) => !open && close()}
        group={group}
        pending={updateGroup.isPending}
        onSubmit={({ body }) => updateGroup.mutate({ groupId, body })}
      />
      <AddMemberSheet
        open={dialog?.type === "add"}
        onOpenChange={(open) => !open && close()}
        group={group}
        pending={addMember.isPending}
        onAdd={(body) => addMember.mutate({ groupId, body })}
      />
      <InviteDialog open={dialog?.type === "invite"} onOpenChange={(open) => !open && close()} groupId={groupId} member={target} />
      <EditPlaceholderDialog
        open={dialog?.type === "rename"}
        onOpenChange={(open) => !open && close()}
        member={target}
        pending={updateMember.isPending}
        onSave={(body) => updateMember.mutate({ groupId, memberId: target.id, body })}
      />
      <ConfirmActionDialog
        open={dialog?.type === "remove"}
        onOpenChange={(open) => !open && close()}
        title={target ? `Remove ${target.displayName}?` : ""}
        description="Their balance must be exactly ₹0.00. They keep read-only access to the group's history and can be added back later."
        confirmLabel="Remove"
        pending={removeMember.isPending}
        onConfirm={(idempotencyKey) => removeMember.mutate({ groupId, memberId: target.id, idempotencyKey })}
      />
      <ConfirmActionDialog
        open={dialog?.type === "transfer"}
        onOpenChange={(open) => !open && close()}
        title={target ? `Make ${target.displayName} the owner?` : ""}
        description="You'll become an admin. Only the new owner can delete the group or transfer ownership again."
        confirmLabel="Transfer ownership"
        variant="primary"
        pending={transfer.isPending}
        onConfirm={(idempotencyKey) => transfer.mutate({ groupId, toMemberId: target.id, idempotencyKey })}
      />
      <ConfirmActionDialog
        open={dialog?.type === "leave"}
        onOpenChange={(open) => !open && close()}
        title="Leave this group?"
        description="Your balance must be exactly ₹0.00. You'll keep read-only access to the history; an admin can add you back."
        confirmLabel="Leave group"
        pending={leave.isPending}
        onConfirm={(idempotencyKey) => leave.mutate({ groupId, idempotencyKey })}
      />
      <ConfirmActionDialog
        open={dialog?.type === "archive"}
        onOpenChange={(open) => !open && close()}
        title="Archive this group?"
        description="It becomes read-only for everyone. The owner or an admin can unarchive it later."
        confirmLabel="Archive"
        variant="primary"
        pending={archive.isPending}
        onConfirm={() => archive.mutate({ groupId })}
      />
      <ConfirmActionDialog
        open={dialog?.type === "delete"}
        onOpenChange={(open) => !open && close()}
        title="Delete this group?"
        description="Only possible when every balance is ₹0.00. It disappears for all members. Archive it instead if you want to keep the history visible."
        confirmLabel="Delete group"
        pending={deleteGroup.isPending}
        onConfirm={() => deleteGroup.mutate({ groupId })}
      />
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/dashboard/split" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-slate-600 hover:text-indigo-600">
      <FaArrowLeft aria-hidden="true" /> All groups
    </Link>
  );
}

function ActionRow({ icon: Icon, label, onClick, danger = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium hover:bg-slate-50 ${
        danger ? "text-red-600" : "text-slate-700"
      }`}
    >
      <Icon aria-hidden="true" /> {label}
    </button>
  );
}

export default SplitGroupPage;
