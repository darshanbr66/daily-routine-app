import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FaUserPlus } from "react-icons/fa";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import LoadingButton from "@/components/common/LoadingButton";

import { searchUsers } from "../api/split.api";
import { placeholderBody, validateEmail, validateName, NAME_MAX } from "../lib/validation";

const MIN_QUERY = 2;

/**
 * Add a registered user (search by name or email) or a placeholder
 * (name + optional email, for someone without an account; they can join
 * later through an invite link). Email is never used to link accounts.
 */
function AddMemberSheet({ open, onOpenChange, group, onAdd, pending }) {
  const [mode, setMode] = useState("search");
  const [typed, setTyped] = useState("");
  const [debounced, setDebounced] = useState("");
  const [placeholder, setPlaceholder] = useState({ displayName: "", email: "" });
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode("search");
    setTyped("");
    setDebounced("");
    setPlaceholder({ displayName: "", email: "" });
    setTouched(false);
  }, [open]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const enabled = open && mode === "search" && debounced.length >= MIN_QUERY;
  const { data: results = [], isFetching, isError } = useQuery({
    queryKey: ["userSearch", debounced.toLowerCase()],
    queryFn: ({ signal }) => searchUsers(debounced, { signal }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const activeUserIds = new Set(group.members.filter((m) => m.status === "active" && m.userId).map((m) => m.userId));
  const nameError = validateName(placeholder.displayName);
  const emailError = validateEmail(placeholder.email);

  const addPlaceholder = (event) => {
    event.preventDefault();
    setTouched(true);
    if (nameError || emailError) return;
    onAdd(placeholderBody(placeholder));
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-2xl sm:bottom-6">
        <SheetHeader>
          <SheetTitle>Add someone</SheetTitle>
          <SheetDescription>Add a person with an account, or a placeholder for someone who hasn't joined yet.</SheetDescription>
        </SheetHeader>

        <div className="px-4 pb-6">
          <div role="tablist" className="mb-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1 text-sm font-medium">
            {[
              ["search", "Has an account"],
              ["placeholder", "Placeholder"],
            ].map(([value, label]) => (
              <button
                key={value}
                role="tab"
                type="button"
                aria-selected={mode === value}
                onClick={() => setMode(value)}
                className={`min-h-10 rounded-lg transition ${mode === value ? "bg-white shadow-sm" : "text-slate-600"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "search" ? (
            <div className="space-y-3">
              <Label htmlFor="split-member-search">Name or email</Label>
              <Input
                id="split-member-search"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="Search people"
                autoComplete="off"
                autoFocus
              />
              {debounced.length < MIN_QUERY && <p className="text-sm text-slate-500">Type at least {MIN_QUERY} characters.</p>}
              {isError && <p className="text-sm text-red-600">Couldn't search right now. Try again, or add a placeholder.</p>}
              {enabled && !isFetching && results.length === 0 && !isError && (
                <p className="text-sm text-slate-500">
                  No one found. You can{" "}
                  <button type="button" className="font-medium text-indigo-600 underline" onClick={() => setMode("placeholder")}>
                    add a placeholder
                  </button>{" "}
                  instead.
                </p>
              )}
              <ul className="divide-y rounded-xl border border-slate-200" aria-busy={isFetching}>
                {results.map((user) => {
                  const already = activeUserIds.has(user.id);
                  return (
                    <li key={user.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{user.name}</p>
                        <p className="truncate text-xs text-slate-500">{user.email}</p>
                      </div>
                      <LoadingButton
                        variant="secondary"
                        className="min-h-10 shrink-0 px-3 py-1.5"
                        disabled={already}
                        loading={pending}
                        onClick={() => onAdd({ userId: user.id })}
                      >
                        {already ? "Member" : <><FaUserPlus aria-hidden="true" /> Add</>}
                      </LoadingButton>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={addPlaceholder} noValidate>
              <div className="space-y-2">
                <Label htmlFor="split-placeholder-name">Name</Label>
                <Input
                  id="split-placeholder-name"
                  value={placeholder.displayName}
                  maxLength={NAME_MAX + 10}
                  onChange={(e) => setPlaceholder((p) => ({ ...p, displayName: e.target.value }))}
                  aria-invalid={touched && Boolean(nameError)}
                  autoFocus
                />
                {touched && nameError && <p className="text-sm text-red-600">{nameError}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="split-placeholder-email">Email (optional)</Label>
                <Input
                  id="split-placeholder-email"
                  type="email"
                  inputMode="email"
                  value={placeholder.email}
                  onChange={(e) => setPlaceholder((p) => ({ ...p, email: e.target.value }))}
                  aria-invalid={touched && Boolean(emailError)}
                />
                {touched && emailError ? (
                  <p className="text-sm text-red-600">{emailError}</p>
                ) : (
                  <p className="text-xs text-slate-500">Only owners and admins see it. It's never used to link an account.</p>
                )}
              </div>
              <LoadingButton type="submit" loading={pending} className="min-h-11 w-full">
                Add placeholder
              </LoadingButton>
            </form>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default AddMemberSheet;
