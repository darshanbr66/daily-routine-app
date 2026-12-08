import { useEffect, useState } from "react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import LoadingButton from "@/components/common/LoadingButton";

import { cleanText, NAME_MAX, validateEmail, validateName } from "../lib/validation";

/** Rename a placeholder or change its contact email (owner/admin). */
function EditPlaceholderDialog({ open, onOpenChange, member, pending, onSave }) {
  const [form, setForm] = useState({ displayName: "", email: "" });
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open && member) {
      setForm({ displayName: member.displayName, email: member.email || "" });
      setTouched(false);
    }
  }, [open, member]);

  if (!member) return null;
  const nameError = validateName(form.displayName);
  const emailError = validateEmail(form.email);

  const submit = (event) => {
    event.preventDefault();
    setTouched(true);
    if (nameError || emailError) return;
    onSave({ displayName: cleanText(form.displayName), email: cleanText(form.email).toLowerCase() });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Edit placeholder</DialogTitle>
          <DialogDescription>Once they join with an account, they manage their own name.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-2">
            <Label htmlFor="split-edit-name">Name</Label>
            <Input
              id="split-edit-name"
              value={form.displayName}
              maxLength={NAME_MAX + 10}
              onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
              aria-invalid={touched && Boolean(nameError)}
            />
            {touched && nameError && <p className="text-sm text-red-600">{nameError}</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="split-edit-email">Email (optional)</Label>
            <Input
              id="split-edit-email"
              type="email"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              aria-invalid={touched && Boolean(emailError)}
            />
            {touched && emailError && <p className="text-sm text-red-600">{emailError}</p>}
          </div>
          <LoadingButton type="submit" loading={pending} className="min-h-11 w-full">
            Save
          </LoadingButton>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default EditPlaceholderDialog;
