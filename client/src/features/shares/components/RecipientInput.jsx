import { useEffect, useId, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Loader2, X } from "lucide-react";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";

import { searchUsers } from "../api/share.api";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_QUERY = 2;
const DEBOUNCE_MS = 250;

const initials = (name = "") =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("") || "?";

function UserAvatar({ user, className = "size-8" }) {
  return (
    <Avatar className={className}>
      {user.avatar && <AvatarImage src={user.avatar} alt="" />}
      <AvatarFallback className="bg-indigo-100 text-[11px] font-medium text-indigo-700">
        {initials(user.name)}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Recipient field for the share dialog.
 *
 * Typing searches registered users (debounced) and shows suggestions
 * below the input. Picking one adds the user by account id. A full
 * email that isn't picked from the list is still accepted, as a plain
 * email (never linked to an account).
 *
 * recipients: [{ email, userId?, name? }]
 */
function RecipientInput({
  recipients,
  onRemove,
  onSelectUser,
  value,
  onValueChange,
  onCommitTyped,
  onRemoveLast,
  placeholder,
  onOpenChange,
}) {
  const listId = useId();
  const listRef = useRef(null);

  const [debounced, setDebounced] = useState("");
  const [open, setOpenState] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const setOpen = (next) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    const timer = setTimeout(
      () => setDebounced(value.trim()),
      DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [value]);

  const enabled = debounced.length >= MIN_QUERY;

  const { data, isFetching, isError } = useQuery({
    queryKey: ["userSearch", debounced.toLowerCase()],
    queryFn: ({ signal }) => searchUsers(debounced, { signal }),
    enabled,
    staleTime: 30_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  const selectedIds = new Set(
    recipients.map((r) => r.userId).filter(Boolean)
  );
  const selectedEmails = new Set(recipients.map((r) => r.email));

  const options = enabled
    ? (data?.data ?? []).filter(
        (u) => !selectedIds.has(u.id) && !selectedEmails.has(u.email)
      )
    : [];

  const typed = value.trim();
  const typedIsEmail = EMAIL_RE.test(typed);
  const showDropdown = open && typed.length >= MIN_QUERY;
  const waiting =
    typed !== debounced || (isFetching && !data);

  // Highlight the first match, but not when a full email is typed that
  // isn't exactly a suggestion (Enter should add what was typed).
  useEffect(() => {
    if (!options.length) {
      setActiveIndex(-1);
      return;
    }
    if (typedIsEmail) {
      setActiveIndex(
        options.findIndex((u) => u.email === typed.toLowerCase())
      );
      return;
    }
    setActiveIndex(0);
    // options is derived each render; its ids are the real dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.map((u) => u.id).join(","), typed, typedIsEmail]);

  // Keep the list visible inside the scrolling dialog body
  useEffect(() => {
    if (showDropdown) {
      listRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [showDropdown, options.length]);

  useEffect(() => {
    if (activeIndex < 0) return;
    listRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const select = (user) => {
    onSelectUser(user);
    setOpen(false);
  };

  const handleKeyDown = (event) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (!showDropdown) setOpen(true);
        else if (options.length)
          setActiveIndex((i) => (i + 1) % options.length);
        break;

      case "ArrowUp":
        event.preventDefault();
        if (options.length)
          setActiveIndex((i) =>
            i <= 0 ? options.length - 1 : i - 1
          );
        break;

      case "Enter":
        if (!typed) return;
        event.preventDefault();
        if (showDropdown && activeIndex >= 0 && options[activeIndex]) {
          select(options[activeIndex]);
        } else if (onCommitTyped(value)) {
          setOpen(false);
        }
        break;

      case ",":
      case ";":
      case "Tab":
        if (typedIsEmail) {
          event.preventDefault();
          if (onCommitTyped(value)) setOpen(false);
        }
        break;

      case "Escape":
        // The dialog's own Escape handling is skipped while open
        if (showDropdown) setOpen(false);
        break;

      case "Backspace":
        if (!value && recipients.length) onRemoveLast();
        break;

      default:
    }
  };

  const activeId =
    showDropdown && activeIndex >= 0
      ? `${listId}-opt-${activeIndex}`
      : undefined;

  return (
    <div className="relative min-w-0">
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5 focus-within:ring-2 focus-within:ring-indigo-200">
        {recipients.map((r) => (
          <span
            key={r.userId || r.email}
            title={r.email}
            className="flex min-w-0 max-w-full items-center gap-1 rounded-full bg-slate-100 py-0.5 pr-2 pl-0.5 text-xs"
          >
            {r.userId ? (
              <UserAvatar
                user={{ name: r.name || r.email, avatar: r.avatar }}
                className="size-5"
              />
            ) : (
              <span className="w-1" />
            )}
            <span className="truncate">{r.name || r.email}</span>
            <button
              type="button"
              title="Remove"
              aria-label={`Remove ${r.name || r.email}`}
              onClick={() => onRemove(r)}
              className="shrink-0 text-slate-500 hover:text-red-500"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        <input
          type="text"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          value={value}
          onChange={(e) => {
            onValueChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => value.trim() && setOpen(true)}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            setOpen(false);
            if (typedIsEmail) onCommitTyped(value);
          }}
          placeholder={placeholder}
          className="min-w-0 flex-1 basis-32 bg-transparent py-1 text-sm outline-none"
        />
      </div>

      {showDropdown && (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          className="absolute top-full right-0 left-0 z-20 mt-1 max-h-64 overflow-y-auto rounded-md border bg-white py-1 shadow-lg"
          // Keep focus in the input so clicks don't trigger blur first
          onMouseDown={(e) => e.preventDefault()}
        >
          {waiting && !options.length ? (
            <p className="flex items-center gap-2 px-3 py-2 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Searching...
            </p>
          ) : isError ? (
            <p className="px-3 py-2 text-xs text-red-500">
              Couldn't search users. You can still enter an email.
            </p>
          ) : options.length === 0 ? (
            <p className="px-3 py-2 text-xs text-slate-500">
              No matching users found.
              {typedIsEmail
                ? ` Press Enter to add ${typed} as an email.`
                : " Enter a full email to invite someone else."}
            </p>
          ) : (
            options.map((user, index) => (
              <div
                key={user.id}
                id={`${listId}-opt-${index}`}
                data-index={index}
                role="option"
                aria-selected={index === activeIndex}
                onClick={() => select(user)}
                onMouseEnter={() => setActiveIndex(index)}
                className={`flex min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2 ${
                  index === activeIndex ? "bg-indigo-50" : ""
                }`}
              >
                <UserAvatar user={user} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">
                    {user.name}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {user.email}
                  </p>
                </div>
                <span
                  className="hidden shrink-0 font-mono text-[10px] text-slate-400 sm:inline"
                  title={`User ID ${user.id}`}
                >
                  #{user.id.slice(-6)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default RecipientInput;
