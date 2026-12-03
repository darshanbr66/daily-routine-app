import { Users } from "lucide-react";

import PersonAvatar from "./PersonAvatar";
import { RoleBadge } from "./SharedNoteHeader";

/**
 * People on the note: name, picture/initials and role. No emails,
 * except guests' (masked, or full for the owner who added them).
 */
function PeopleCard({ collaborators = [], others = 0 }) {
  return (
    <section
      className="min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm"
      aria-labelledby="people-heading"
    >
      <h2
        id="people-heading"
        className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900"
      >
        <Users className="h-4 w-4 text-slate-500" />
        People
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
          {collaborators.length + others}
        </span>
      </h2>

      <ul className="divide-y divide-slate-100">
        {collaborators.map((person, i) => (
          <li
            key={`${person.name}-${i}`}
            className="flex min-w-0 items-center gap-3 px-4 py-2.5"
          >
            <PersonAvatar
              name={person.name}
              avatar={person.avatar}
              size="sm"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-900">
                {person.name}
                {person.isYou && (
                  <span className="font-normal text-slate-500"> (you)</span>
                )}
              </span>
              {person.guest && (
                <span className="block text-xs text-slate-500">
                  Guest · email access
                </span>
              )}
            </span>
            <RoleBadge role={person.role} />
          </li>
        ))}
      </ul>

      {others > 0 && (
        <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
          and {others} {others === 1 ? "other person" : "other people"}
        </p>
      )}
    </section>
  );
}

export default PeopleCard;
