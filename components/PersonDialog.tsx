// ---------------------------------------------------------------------------
// components/PersonDialog.tsx
//
// Add a person, change someone's rights, or grant access to someone who is
// waiting / was removed. Access level presets fill in the rights; ticking
// individual rights switches the person to a matching preset or "Custom".
// ---------------------------------------------------------------------------

"use client";

import React, { useEffect, useState } from "react";
import { addPerson, presetPermissions, restorePerson, updatePerson } from "@/lib/auth";
import { ALL_PERMISSIONS, PERMISSIONS, ROLE_DESCRIPTIONS, roleForPermissions } from "@/lib/permissions";
import { ROLE_LABELS } from "@/lib/constants";
import type { Permission, UserProfile, UserRole } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const LEVELS: UserRole[] = ["admin", "store_picker", "receiving_bay", "custom"];

export type PersonDialogMode = { kind: "add" } | { kind: "edit"; person: UserProfile } | { kind: "grant"; person: UserProfile };

export interface PersonDialogProps {
  mode: PersonDialogMode | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  /** The signed-in admin. */
  me: UserProfile;
  /** True when the person being edited is the only active admin. */
  isLastAdmin: (uid: string) => boolean;
}

export function PersonDialog({ mode, onClose, onSaved, me, isLastAdmin }: PersonDialogProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("store_picker");
  const [perms, setPerms] = useState<Permission[]>(presetPermissions("store_picker"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const person = mode && mode.kind !== "add" ? mode.person : null;
  const editingSelf = person?.uid === me.uid;
  // Never let the last admin (or yourself) drop admin rights by accident.
  const adminLocked = !!person && person.role === "admin" && person.active && (editingSelf || isLastAdmin(person.uid));

  useEffect(() => {
    if (!mode) return;
    setError(null);
    setBusy(false);
    if (mode.kind === "add") {
      setName("");
      setEmail("");
      setRole("store_picker");
      setPerms(presetPermissions("store_picker"));
    } else {
      const p = mode.person;
      const startRole: UserRole = mode.kind === "grant" && p.role === "custom" && (p.permissions ?? []).length === 0 ? "store_picker" : p.role;
      setName(p.displayName);
      setEmail(p.email);
      setRole(startRole);
      setPerms(startRole === "admin" ? ALL_PERMISSIONS : Array.isArray(p.permissions) && p.permissions.length ? p.permissions : presetPermissions(startRole));
    }
  }, [mode]);

  const chooseLevel = (level: UserRole) => {
    if (adminLocked && level !== "admin") return;
    setRole(level);
    if (level === "admin") setPerms(ALL_PERMISSIONS);
    else if (level !== "custom") setPerms(presetPermissions(level));
  };

  const toggle = (perm: Permission) => {
    if (role === "admin") return;
    const next = perms.includes(perm) ? perms.filter((p) => p !== perm) : [...perms, perm];
    setPerms(next);
    setRole(roleForPermissions(next));
  };

  const save = async () => {
    if (!mode) return;
    setError(null);
    if (role !== "admin" && perms.length === 0) {
      setError("Give at least one right, or use Remove access instead.");
      return;
    }
    setBusy(true);
    try {
      if (mode.kind === "add") {
        const res = await addPerson({ displayName: name, email, role, permissions: perms }, me.uid);
        onSaved(
          res.kind === "invited"
            ? `${name.trim()} was added. We emailed ${email.trim().toLowerCase()} a link to choose their password.`
            : `${name.trim()} already had a login, so their access was switched back on.`
        );
      } else {
        await updatePerson(mode.person.uid, { displayName: name, role, permissions: perms });
        if (mode.kind === "grant") await restorePerson(mode.person.uid);
        onSaved(mode.kind === "grant" ? `${name.trim()} now has access.` : `Saved ${name.trim()}'s rights.`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const title = !mode ? "" : mode.kind === "add" ? "Add a person" : mode.kind === "grant" ? `Give ${mode.person.displayName} access` : `Edit ${mode.person.displayName}`;

  return (
    <Dialog open={!!mode} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {mode?.kind === "add"
              ? "They'll get an email with a link to choose their own password. You never see or set it."
              : "Changes apply on their screen straight away."}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive">
            <AlertTitle>Couldn&apos;t save</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="person-name" className="mb-1.5 block">Name</Label>
            <Input id="person-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Thandi Nkosi" autoComplete="off" />
          </div>
          <div>
            <Label htmlFor="person-email" className="mb-1.5 block">Email</Label>
            <Input
              id="person-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              disabled={mode?.kind !== "add"}
              autoComplete="off"
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-sm font-medium">Access level</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {LEVELS.map((level) => {
              const selected = role === level;
              const disabled = adminLocked && level !== "admin";
              return (
                <label
                  key={level}
                  className={`flex cursor-pointer gap-3 rounded-md border p-3 text-sm ${selected ? "border-primary bg-primary/5" : ""} ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
                >
                  <input
                    type="radio"
                    name="access-level"
                    className="mt-0.5"
                    checked={selected}
                    disabled={disabled}
                    onChange={() => chooseLevel(level)}
                  />
                  <span>
                    <span className="block font-medium">{ROLE_LABELS[level]}</span>
                    <span className="block text-xs text-muted-foreground">{ROLE_DESCRIPTIONS[level]}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {adminLocked && (
            <p className="text-xs text-muted-foreground">
              {editingSelf ? "You can't take admin rights away from yourself." : "This is the only admin, so they must stay an admin."}
            </p>
          )}
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="mb-1.5 text-sm font-medium">
            Rights {role === "admin" && <span className="font-normal text-muted-foreground">(admins have all of them)</span>}
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PERMISSIONS.map((p) => (
              <label key={p.key} className={`flex gap-3 rounded-md border p-3 text-sm ${role === "admin" ? "opacity-60" : "cursor-pointer"}`}>
                <input type="checkbox" className="mt-0.5" checked={perms.includes(p.key)} disabled={role === "admin"} onChange={() => toggle(p.key)} />
                <span>
                  <span className="block font-medium">{p.label}</span>
                  <span className="block text-xs text-muted-foreground">{p.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "Saving…" : mode?.kind === "add" ? "Add and send invite" : mode?.kind === "grant" ? "Give access" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
