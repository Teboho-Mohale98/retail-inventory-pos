"use client";

// ---------------------------------------------------------------------------
// app/(app)/settings/page.tsx
//
// Settings → People (admins only): add people, set each person's access level
// and individual rights, remove or restore access, resend set-password links,
// and approve people who are waiting for access.
// ---------------------------------------------------------------------------

import React, { useMemo, useState } from "react";
import { Mail, Pencil, RotateCcw, UserMinus, UserPlus, Users } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { usePeople } from "@/hooks/usePeople";
import { removePerson, sendPasswordEmail } from "@/lib/auth";
import { effectivePermissions, PERMISSIONS } from "@/lib/permissions";
import { ROLE_LABELS } from "@/lib/constants";
import { formatDate } from "@/lib/utils";
import type { UserProfile } from "@/lib/types";
import { PersonDialog, type PersonDialogMode } from "@/components/PersonDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type Status = "active" | "waiting" | "removed";
const statusOf = (p: UserProfile): Status => (p.active ? "active" : p.removedAt ? "removed" : "waiting");
const STATUS_ORDER: Record<Status, number> = { waiting: 0, active: 1, removed: 2 };

export default function SettingsPage() {
  const { profile, isAdmin } = useAuth();
  const { people, loading, error } = usePeople(isAdmin);
  const [dialog, setDialog] = useState<PersonDialogMode | null>(null);
  const [removing, setRemoving] = useState<UserProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const sorted = useMemo(
    () =>
      [...people].sort(
        (a, b) => STATUS_ORDER[statusOf(a)] - STATUS_ORDER[statusOf(b)] || a.displayName.localeCompare(b.displayName)
      ),
    [people]
  );
  const activeAdmins = people.filter((p) => p.active && p.role === "admin");
  const isLastAdmin = (uid: string) => activeAdmins.length === 1 && activeAdmins[0].uid === uid;
  const waiting = sorted.filter((p) => statusOf(p) === "waiting");

  if (!profile || !isAdmin) {
    return <p className="py-16 text-center text-sm text-muted-foreground">Only admins can open Settings.</p>;
  }

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await removePerson(removing.uid, profile.uid);
      setNote({ tone: "success", text: `${removing.displayName} can no longer use StockPulse.` });
      setRemoving(null);
    } catch (err) {
      setNote({ tone: "error", text: err instanceof Error ? err.message : "Could not remove access." });
    } finally {
      setBusy(false);
    }
  };

  const resend = async (p: UserProfile) => {
    try {
      await sendPasswordEmail(p.email);
      setNote({ tone: "success", text: `Sent a set-password link to ${p.email}.` });
    } catch (err) {
      setNote({ tone: "error", text: err instanceof Error ? err.message : "Could not send the email." });
    }
  };

  const rightsSummary = (p: UserProfile) => {
    if (p.role === "admin") return "Everything";
    const perms = effectivePermissions({ ...p, active: true });
    const labels = PERMISSIONS.filter((x) => perms.has(x.key)).map((x) => x.label);
    return labels.length ? labels.join(", ") : "None";
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Settings</h1>
        <p className="text-sm text-muted-foreground">Manage who can use StockPulse and what each person can do.</p>
      </div>

      {note && (
        <Alert variant={note.tone === "error" ? "destructive" : "default"}>
          <AlertTitle>{note.tone === "error" ? "Something went wrong" : "Done"}</AlertTitle>
          <AlertDescription>{note.text}</AlertDescription>
        </Alert>
      )}

      {waiting.length > 0 && (
        <Alert>
          <AlertTitle>{waiting.length === 1 ? "1 person is" : `${waiting.length} people are`} waiting for access</AlertTitle>
          <AlertDescription>
            They signed in but have no rights yet. Use &quot;Give access&quot; to let them in, or leave them waiting.
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-4 w-4" /> People
            </CardTitle>
            <CardDescription>
              {people.filter((p) => p.active).length} with access · {activeAdmins.length} admin{activeAdmins.length === 1 ? "" : "s"}
            </CardDescription>
          </div>
          <Button onClick={() => setDialog({ kind: "add" })}>
            <UserPlus className="h-4 w-4" /> Add person
          </Button>
        </CardHeader>
        <CardContent>
          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Couldn&apos;t load people</AlertTitle>
              <AlertDescription>
                {error.message}. If this says &quot;permissions&quot;, deploy the latest Firestore rules.
              </AlertDescription>
            </Alert>
          ) : loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading people…</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    <TableHead>Access level</TableHead>
                    <TableHead>Rights</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map((p) => {
                    const status = statusOf(p);
                    const self = p.uid === profile.uid;
                    return (
                      <TableRow key={p.uid} className={status === "removed" ? "opacity-60" : undefined}>
                        <TableCell>
                          <p className="font-medium">
                            {p.displayName} {self && <span className="text-xs font-normal text-muted-foreground">(you)</span>}
                          </p>
                          <p className="text-xs text-muted-foreground">{p.email}</p>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{ROLE_LABELS[p.role] ?? p.role}</Badge>
                        </TableCell>
                        <TableCell className="max-w-[320px] text-xs text-muted-foreground">
                          {status === "active" ? rightsSummary(p) : "—"}
                        </TableCell>
                        <TableCell>
                          {status === "active" && <Badge variant="success">Active</Badge>}
                          {status === "waiting" && <Badge variant="warning">Waiting for access</Badge>}
                          {status === "removed" && (
                            <span className="text-xs text-muted-foreground">
                              Removed{p.removedAt ? ` ${formatDate(p.removedAt)}` : ""}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            {status === "active" ? (
                              <>
                                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "edit", person: p })}>
                                  <Pencil className="h-3.5 w-3.5" /> Edit
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => void resend(p)} title="Email a link to set or reset their password">
                                  <Mail className="h-3.5 w-3.5" /> Password link
                                </Button>
                                {!self && !isLastAdmin(p.uid) && (
                                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoving(p)}>
                                    <UserMinus className="h-3.5 w-3.5" /> Remove
                                  </Button>
                                )}
                              </>
                            ) : (
                              <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "grant", person: p })}>
                                {status === "removed" ? <RotateCcw className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />}
                                {status === "removed" ? "Restore access" : "Give access"}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <PersonDialog
        mode={dialog}
        onClose={() => setDialog(null)}
        onSaved={(text) => setNote({ tone: "success", text })}
        me={profile}
        isLastAdmin={isLastAdmin}
      />

      <Dialog open={!!removing} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.displayName}&apos;s access?</DialogTitle>
            <DialogDescription>
              They&apos;ll be blocked from StockPulse straight away, even if they&apos;re signed in right now. Their past
              sales and stock changes stay in the history. You can restore their access later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void confirmRemove()} disabled={busy}>
              {busy ? "Removing…" : "Remove access"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
