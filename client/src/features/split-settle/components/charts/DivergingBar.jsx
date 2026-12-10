/**
 * Diverging bar (UI/UX guidelines §7; phase-4 plan §9.2): left of the
 * centre = owes (amber), right = is owed (emerald). Width comes from
 * `permille` (0…1000, lib/balanceView.js barPermille) — display geometry
 * only; the amount itself is always in the row's text. Responsive via
 * viewBox; decorative for screen readers when the row text carries the
 * meaning (`label` omitted), otherwise role="img" with the label.
 */
function DivergingBar({ permille = 0, direction = "settled", label }) {
  const width = Number.isSafeInteger(permille) && permille > 0 ? Math.min(permille, 1000) : 0;
  const x = direction === "owe" ? 1000 - width : 1000;
  const fill = direction === "owe" ? "#d97706" : "#059669"; // amber-600 / emerald-600
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  return (
    <svg viewBox="0 0 2000 24" preserveAspectRatio="none" className="h-2 w-full" {...a11y}>
      <rect x="0" y="8" width="2000" height="8" rx="4" fill="#e2e8f0" />
      <rect x="997" y="0" width="6" height="24" fill="#94a3b8" />
      {width > 0 && direction !== "settled" && <rect x={x} y="4" width={width} height="16" rx="4" fill={fill} />}
    </svg>
  );
}

export default DivergingBar;
