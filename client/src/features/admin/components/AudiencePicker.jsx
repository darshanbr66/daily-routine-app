import { useState } from "react";
import { X } from "lucide-react";

import { useAudience } from "../hooks/useAnnouncements";
import SearchField from "./SearchField";

const MAX_SELECTED = 500;

/**
 * Everyone who can receive announcements, or some of them. `savedId` is the
 * saved draft; the server decides who is eligible, so it is needed first.
 */
function AudiencePicker({ savedId, audience, onChange }) {
  const [search, setSearch] = useState("");
  const { data, isLoading, isError } = useAudience(savedId, search);
  // People added on this page, before the draft is saved
  const [added, setAdded] = useState({});

  const known = new Map(
    [...(data?.selected ?? []), ...Object.values(added)].map((person) => [person.id, person])
  );
  const setUsers = (users) => onChange({ type: "selected", users });
  const add = (person) => {
    setAdded((current) => ({ ...current, [person.id]: { ...person, eligible: true } }));
    setUsers([...audience.users, person.id]);
  };
  const suggestions = (data?.suggestions ?? []).filter(
    ({ id }) => !audience.users.includes(id)
  );

  return (
    <fieldset className="space-y-3">
      <legend className="text-lg font-semibold text-slate-900">Recipients</legend>
      <p className="text-sm text-slate-500">
        Only active users with a verified email who turned on product updates.
        This is checked again before each email.
      </p>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="audience"
          checked={audience.type === "all"}
          onChange={() => onChange({ type: "all", users: [] })}
          className="size-4 accent-indigo-600"
        />
        <span>
          Everyone who is eligible
          {data && ` (${data.everyone} now)`}
        </span>
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name="audience"
          checked={audience.type === "selected"}
          onChange={() => setUsers([])}
          className="size-4 accent-indigo-600"
        />
        Selected people
      </label>

      {audience.type === "selected" &&
        (!savedId ? (
          <p className="text-sm text-slate-600">
            Save the draft first, then choose people here.
          </p>
        ) : (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <SearchField
              label="Search eligible people"
              value={search}
              onChange={setSearch}
            />
            {isError && (
              <p role="alert" className="text-sm text-red-600">
                Failed to load people.
              </p>
            )}
            {data && suggestions.length === 0 && !isLoading && (
              <p className="text-sm text-slate-500">
                {search ? "No other eligible people match." : "No other eligible people."}
              </p>
            )}
            <ul className="flex flex-wrap gap-2">
              {suggestions.map((person) => (
                <li key={person.id} className="max-w-full">
                  <button
                    type="button"
                    disabled={audience.users.length >= MAX_SELECTED}
                    onClick={() => add(person)}
                    className="max-w-full truncate rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm hover:border-indigo-500"
                  >
                    + {person.name} ({person.email})
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-sm font-medium text-slate-700">
              {audience.users.length} selected
            </p>
            <ul className="space-y-1">
              {audience.users.map((id) => {
                const person = known.get(id);
                const name = person?.name ?? "Unknown user";
                return (
                  <li key={id} className="flex items-center gap-2 text-sm">
                    <button
                      type="button"
                      aria-label={`Remove ${name}`}
                      onClick={() => setUsers(audience.users.filter((user) => user !== id))}
                      className="rounded p-1 text-slate-500 hover:bg-slate-200"
                    >
                      <X className="size-4" />
                    </button>
                    <span className="min-w-0 break-words">
                      {name}
                      {person && !person.eligible && (
                        <span className="text-amber-700"> (can&apos;t receive announcements now)</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
    </fieldset>
  );
}

export default AudiencePicker;
