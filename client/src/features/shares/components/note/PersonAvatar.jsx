import { useState } from "react";

import { cn } from "@/lib/utils";

const PALETTE = [
  "bg-indigo-100 text-indigo-700",
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-800",
  "bg-rose-100 text-rose-700",
  "bg-sky-100 text-sky-700",
  "bg-violet-100 text-violet-700",
  "bg-teal-100 text-teal-700",
];

const initialsOf = (name = "") => {
  const parts = String(name)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};

// Same person, same colour, everywhere on the page
const toneOf = (name = "") => {
  let hash = 0;
  for (const ch of String(name)) hash = (hash * 31 + ch.codePointAt(0)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
};

const SIZES = {
  xs: "h-7 w-7 text-[10px] tracking-tight",
  sm: "h-8 w-8 text-xs",
  md: "h-9 w-9 text-sm",
};

/**
 * Profile picture, or initials on a stable colour.
 */
function PersonAvatar({ name, avatar, size = "sm", className, ring = false }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(avatar) && !failed;

  return (
    <span
      title={name}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold",
        SIZES[size],
        !showImage && toneOf(name),
        ring && "ring-2 ring-white",
        className
      )}
    >
      {showImage ? (
        <img
          src={avatar}
          alt=""
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
          referrerPolicy="no-referrer"
        />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
}

/**
 * Overlapping avatars with a "+N" chip.
 */
export function AvatarStack({ people = [], extra = 0, max = 4, size = "sm" }) {
  const shown = people.slice(0, max);
  const hidden = people.length - shown.length + extra;

  return (
    <div className="flex items-center -space-x-1.5">
      {shown.map((p, i) => (
        <PersonAvatar
          key={`${p.name}-${i}`}
          name={p.name}
          avatar={p.avatar}
          size={size}
          ring
        />
      ))}
      {hidden > 0 && (
        <span
          className={cn(
            "inline-flex shrink-0 items-center justify-center rounded-full bg-slate-100 font-medium text-slate-600 ring-2 ring-white",
            SIZES[size]
          )}
          title={`${hidden} more`}
        >
          +{hidden}
        </span>
      )}
    </div>
  );
}

export default PersonAvatar;
