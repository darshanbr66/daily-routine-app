import { FaEllipsisV } from "react-icons/fa";

import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { memberActions, ROLE_LABELS, sortMembers } from "../lib/permissions";

const initials = (name) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");

/**
 * Members of a group with the actions the viewer may take on each
 * (owner/admin only; never on the owner or on themselves). The owner is
 * not labelled: every active member has the same rights over expenses.
 */
function MemberList({ group, onAction }) {
  const members = sortMembers(group.members);
  return (
    <ul className="divide-y rounded-2xl border border-slate-200 bg-white">
      {members.map((member) => {
        const actions = memberActions(group, member);
        const any = Object.values(actions).some(Boolean);
        const former = member.status !== "active";
        return (
          <li key={member.id} className={`flex items-center gap-3 px-4 py-3 ${former ? "opacity-70" : ""}`}>
            <div
              aria-hidden="true"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                member.isPlaceholder ? "border border-dashed border-slate-300 text-slate-500" : "bg-indigo-100 text-indigo-700"
              }`}
            >
              {initials(member.displayName) || "?"}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">
                {member.displayName}
                {member.isMe && <span className="text-slate-500"> (you)</span>}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                {/* neutral presentation: no "Owner" label; "Admin" marks the group-management role only */}
                {member.status === "active" && member.role === "admin" && <Badge variant="secondary">{ROLE_LABELS.admin}</Badge>}
                {member.isPlaceholder && <span>Placeholder · hasn't joined</span>}
                {member.status === "left" && <span>Left the group</span>}
                {member.status === "removed" && <span>Removed</span>}
                {member.email && <span className="truncate">{member.email}</span>}
              </div>
            </div>
            {any && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                  aria-label={`Actions for ${member.displayName}`}
                >
                  <FaEllipsisV aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {actions.invite && <DropdownMenuItem onSelect={() => onAction("invite", member)}>Invite link</DropdownMenuItem>}
                  {actions.rename && <DropdownMenuItem onSelect={() => onAction("rename", member)}>Edit name or email</DropdownMenuItem>}
                  {actions.changeRole && member.role === "member" && (
                    <DropdownMenuItem onSelect={() => onAction("makeAdmin", member)}>Make admin</DropdownMenuItem>
                  )}
                  {actions.changeRole && member.role === "admin" && (
                    <DropdownMenuItem onSelect={() => onAction("makeMember", member)}>Remove admin role</DropdownMenuItem>
                  )}
                  {actions.makeOwner && (
                    <DropdownMenuItem onSelect={() => onAction("transfer", member)}>Make owner</DropdownMenuItem>
                  )}
                  {actions.remove && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-red-600" onSelect={() => onAction("remove", member)}>
                        Remove from group
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default MemberList;
