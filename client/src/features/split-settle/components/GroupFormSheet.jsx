import { useEffect, useMemo, useState } from "react";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import LoadingButton from "@/components/common/LoadingButton";

import { CURRENCIES, GROUP_COLORS, GROUP_TYPES, NAME_MAX, groupBody, validateName } from "../lib/validation";
import { newIdempotencyKey } from "../lib/idempotency";
import { SWATCH_CLASSES } from "../lib/colors";

const emptyForm = { name: "", type: "home", icon: "", color: "indigo", currency: "INR", membersCanAddMembers: true };

const fromGroup = (group) => ({
  name: group.name,
  type: group.type,
  icon: group.icon || "",
  color: group.color,
  currency: group.currency,
  membersCanAddMembers: group.settings.membersCanAddMembers,
});

/**
 * Create a group, or edit an existing one (owner/admin). The currency
 * picker lists enabled currencies only and is disabled once the group
 * has financial activity (the server enforces it either way).
 */
function GroupFormSheet({ open, onOpenChange, group, onSubmit, pending }) {
  const editing = Boolean(group);
  const [form, setForm] = useState(emptyForm);
  const [touched, setTouched] = useState(false);
  // one key per "create" sheet, so a double submit or a retry can't create two groups
  const idempotencyKey = useMemo(() => (open ? newIdempotencyKey() : null), [open]);

  useEffect(() => {
    if (open) {
      setForm(group ? fromGroup(group) : emptyForm);
      setTouched(false);
    }
  }, [open, group]);

  const nameError = validateName(form.name, "Group name");
  const currencyLocked = editing && group.balancesAsOfSequence > 0;
  const set = (field) => (event) => {
    const value = event && event.target ? (event.target.type === "checkbox" ? event.target.checked : event.target.value) : event;
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const submit = (event) => {
    event.preventDefault();
    setTouched(true);
    if (nameError) return;
    const body = groupBody(form);
    if (editing && body.currency === group.currency) delete body.currency;
    onSubmit({ body, idempotencyKey });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl sm:rounded-2xl sm:bottom-6">
        <SheetHeader>
          <SheetTitle>{editing ? "Group settings" : "New group"}</SheetTitle>
          <SheetDescription>
            {editing ? "Only the owner and admins can change these." : "You'll be the owner. You can add people next."}
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={submit} className="space-y-5 px-4 pb-6" noValidate>
          <div className="space-y-2">
            <Label htmlFor="split-group-name">Group name</Label>
            <Input
              id="split-group-name"
              value={form.name}
              maxLength={NAME_MAX + 10}
              onChange={set("name")}
              onBlur={() => setTouched(true)}
              placeholder="e.g. Flat 4B, Goa trip"
              aria-invalid={touched && Boolean(nameError)}
              aria-describedby="split-group-name-error"
              autoFocus
            />
            {touched && nameError && (
              <p id="split-group-name-error" className="text-sm text-red-600">
                {nameError}
              </p>
            )}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Type</legend>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {GROUP_TYPES.map((type) => (
                <button
                  key={type.value}
                  type="button"
                  onClick={() => set("type")(type.value)}
                  aria-pressed={form.type === type.value}
                  className={`flex min-h-11 flex-col items-center justify-center rounded-xl border px-2 py-2 text-xs font-medium transition ${
                    form.type === type.value ? "border-indigo-600 bg-indigo-50 text-indigo-700" : "border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <span className="text-lg" aria-hidden="true">
                    {type.icon}
                  </span>
                  {type.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-[5rem_1fr] gap-3">
            <div className="space-y-2">
              <Label htmlFor="split-group-icon">Emoji</Label>
              <Input id="split-group-icon" value={form.icon} maxLength={16} onChange={set("icon")} placeholder="🏠" />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Colour</legend>
              <div className="flex flex-wrap gap-2">
                {GROUP_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => set("color")(color)}
                    aria-label={color}
                    aria-pressed={form.color === color}
                    className={`h-9 w-9 rounded-full ${SWATCH_CLASSES[color]} ${
                      form.color === color ? "ring-2 ring-slate-900 ring-offset-2" : ""
                    }`}
                  />
                ))}
              </div>
            </fieldset>
          </div>

          <div className="space-y-2">
            <Label htmlFor="split-group-currency">Currency</Label>
            <select
              id="split-group-currency"
              value={form.currency}
              onChange={set("currency")}
              disabled={currencyLocked}
              className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm disabled:opacity-60"
            >
              {CURRENCIES.map((currency) => (
                <option key={currency.code} value={currency.code}>
                  {currency.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-500">
              {currencyLocked
                ? "The currency can't change once the group has expenses or settlements."
                : "All amounts in a group use one currency. More currencies are coming."}
            </p>
          </div>

          <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 text-sm">
            <span>
              <span className="font-medium">Members can add people</span>
              <span className="block text-xs text-slate-500">Otherwise only the owner and admins can.</span>
            </span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-indigo-600"
              checked={form.membersCanAddMembers}
              onChange={set("membersCanAddMembers")}
            />
          </label>

          <LoadingButton type="submit" loading={pending} className="w-full min-h-11">
            {editing ? "Save changes" : "Create group"}
          </LoadingButton>
        </form>
      </SheetContent>
    </Sheet>
  );
}

export default GroupFormSheet;
