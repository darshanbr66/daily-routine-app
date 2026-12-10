import { formatMoney } from "./money.js";

/**
 * Phase 7 presentation (UI/UX §3.1). Pure; figures are formatted, never
 * computed. Groups being checked are named in a sentence, never guessed.
 */
export const heroText = (data) => {
  if (!data || !Number.isSafeInteger(data.netMinor)) return { tone: "verifying", title: "Checking balances…", detail: "" };
  const c = data.currency || "INR";
  const detail = `↓ owed ${formatMoney(data.youAreOwedMinor, c)} · ↑ you owe ${formatMoney(data.youOweMinor, c)}`;
  if (data.netMinor > 0) return { tone: "owed", title: `Overall you are owed ${formatMoney(data.netMinor, c)}`, detail };
  if (data.netMinor < 0) return { tone: "owe", title: `Overall you owe ${formatMoney(-data.netMinor, c)}`, detail };
  return { tone: "settled", title: "You're all settled up", detail: data.youOweMinor || data.youAreOwedMinor ? detail : "" };
};

export const checkingText = (n) => (n > 0 ? `${n} ${n === 1 ? "group is" : "groups are"} being checked and not included.` : null);

export const personRow = (p, currency = "INR") => ({
  key: p.key,
  name: p.name,
  placeholder: Boolean(p.placeholder),
  tone: p.netMinor > 0 ? "owed" : "owe",
  text: p.netMinor > 0 ? `owes you ${formatMoney(p.netMinor, currency)}` : `you owe ${formatMoney(-p.netMinor, currency)}`,
  groupsText: p.groups.length === 1 ? p.groups[0].groupName : `${p.groups.length} groups`,
});

/** Bar widths in per mille of the largest bucket (BigInt, no floating point). */
export const bucketBars = (buckets) => {
  const max = buckets.reduce((m, b) => (b.totalMinor > m ? b.totalMinor : m), 0);
  return buckets.map((b) => ({ ...b, permille: max > 0 ? Number((BigInt(b.totalMinor) * 1000n) / BigInt(max)) : 0 }));
};

export const monthBounds = (now = new Date()) => {
  const iso = now.toISOString().slice(0, 10);
  return { from: `${iso.slice(0, 7)}-01`, to: iso };
};
