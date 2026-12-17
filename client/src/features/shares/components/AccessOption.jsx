/**
 * Selectable card used by the share dialog (radio semantics).
 */
function AccessOption({
  active,
  icon: Icon,
  title,
  description,
  onClick,
  disabled = false,
  badge = null,
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-disabled={disabled}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full min-w-0 items-start gap-3 rounded-lg border p-3 text-left transition ${
        active
          ? "border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600"
          : disabled
            ? "cursor-not-allowed opacity-60"
            : "hover:bg-slate-50"
      }`}
    >
      <Icon
        className={`mt-0.5 h-4 w-4 shrink-0 ${
          active ? "text-indigo-600" : "text-slate-500"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium">{title}</span>
          {badge}
        </span>
        <span className="block text-xs text-slate-500">{description}</span>
      </span>
    </button>
  );
}

export default AccessOption;
