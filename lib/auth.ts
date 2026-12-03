// ---------------------------------------------------------------------------
// lib/auth.ts
//
// Firebase Auth + people management. The `users/{uid}` Firestore document
// holds each person's access level, rights and active flag; firestore.rules
// enforces them.
//
// How people get in:
//   - The very first account becomes the admin (one-time bootstrap, guarded
//     by the `settings/bootstrap` document).
//   - After that, only admins add people (Settings → People). The new person
//     gets an email link to choose their own password.
//   - Anyone else who manages to create a login lands as "waiting for
//     access" with no rights until an admin grants some.
// ---------------------------------------------------------------------------

import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type User as AuthUser,
} from "firebase/auth";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { getAuthService, getDb, getProvisioningAuth } from "./firebase";
import { ROLE_PRESETS } from "./permissions";
import type { Permission, UserProfile, UserRole } from "./types";

const BOOTSTRAP_DOC = ["settings", "bootstrap"] as const;

/** Adapts a `users/{uid}` document into a typed profile. */
export function profileFromData(uid: string, data: Record<string, unknown>): UserProfile {
  const created = (data.createdAt as { toDate?: () => Date } | undefined)?.toDate?.();
  const removed = (data.removedAt as { toDate?: () => Date } | undefined)?.toDate?.();
  return {
    ...(data as unknown as UserProfile),
    uid,
    active: data.active === true,
    createdAt: created ? created.toISOString() : ((data.createdAt as string) ?? ""),
    removedAt: removed ? removed.toISOString() : ((data.removedAt as string) || undefined),
  };
}

/** Maps a Firebase Auth user to the Firestore `users/{uid}` profile (or null). */
export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(doc(getDb(), "users", uid));
  return snap.exists() ? profileFromData(snap.id, snap.data()) : null;
}

/**
 * Called when a signed-in person has no profile. On a brand-new workspace
 * the first person becomes admin; otherwise they get an inactive "waiting for
 * access" profile so an admin can see and approve them in Settings.
 */
export async function provisionMissingProfile(user: { uid: string; displayName: string; email: string }): Promise<void> {
  const db = getDb();
  const bootstrapRef = doc(db, ...BOOTSTRAP_DOC);
  const userRef = doc(db, "users", user.uid);

  const base = {
    uid: user.uid,
    displayName: user.displayName || user.email.split("@")[0] || "New person",
    email: user.email.toLowerCase(),
    createdAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const bootstrap = await tx.get(bootstrapRef);
      if (bootstrap.exists()) throw new Error("already-bootstrapped");
      tx.set(bootstrapRef, { adminUid: user.uid, createdAt: serverTimestamp() });
      tx.set(userRef, { ...base, role: "admin", permissions: [], active: true });
    });
  } catch {
    // Workspace already has an admin (or the rules refused the bootstrap):
    // register as waiting for access, with no rights.
    await setDoc(userRef, { ...base, role: "custom", permissions: [], active: false });
  }
}

/**
 * Makes sure the bootstrap marker exists. Workspaces created before people
 * management have admins but no marker; without it the next new login could
 * claim admin. Run whenever an admin is signed in. Safe to call repeatedly.
 */
export async function ensureBootstrapMarker(adminUid: string): Promise<void> {
  const ref = doc(getDb(), ...BOOTSTRAP_DOC);
  const snap = await getDoc(ref);
  if (!snap.exists()) await setDoc(ref, { adminUid, createdAt: serverTimestamp() });
}

/** Signs an existing user in with email + password. */
export async function login(email: string, password: string): Promise<AuthUser> {
  const credential = await signInWithEmailAndPassword(getAuthService(), email.trim(), password);
  return credential.user;
}

/** Sends a "choose / reset your password" email. */
export async function sendPasswordEmail(email: string): Promise<void> {
  await sendPasswordResetEmail(getAuthService(), email.trim().toLowerCase());
}

/** Signs the current session out (no-op when already signed out). */
export async function logout(): Promise<void> {
  await signOut(getAuthService());
}

// ---------------------------------------------------------------------------
// People management (admins only; enforced by firestore.rules)
// ---------------------------------------------------------------------------

export interface PersonInput {
  displayName: string;
  email: string;
  role: UserRole;
  permissions: Permission[];
}

function randomPassword(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("") + "Aa1!";
}

async function findProfileByEmail(email: string): Promise<UserProfile | null> {
  const snap = await getDocs(query(collection(getDb(), "users"), where("email", "==", email)));
  return snap.empty ? null : profileFromData(snap.docs[0].id, snap.docs[0].data());
}

/** Rights stored for a person: admins store none (they have everything). */
function storedPermissions(role: UserRole, permissions: Permission[]): Permission[] {
  return role === "admin" ? [] : [...new Set(permissions)];
}

export type AddPersonResult = { kind: "invited" | "granted"; profile: UserProfile };

/**
 * Adds a person: creates their login (with a random password nobody knows),
 * saves their rights, and emails them a link to choose their own password.
 * If the email already belongs to someone waiting for access or removed, their
 * existing profile is updated and re-activated instead.
 */
export async function addPerson(input: PersonInput, adminUid: string): Promise<AddPersonResult> {
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.trim();
  if (!displayName) throw new Error("Enter the person's name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");

  const existing = await findProfileByEmail(email);
  if (existing?.active) throw new Error(`${email} already has access. Edit their rights instead.`);
  if (existing) {
    await updatePerson(existing.uid, { displayName, role: input.role, permissions: input.permissions });
    await restorePerson(existing.uid);
    return { kind: "granted", profile: { ...existing, displayName, role: input.role, active: true } };
  }

  const provisioning = await getProvisioningAuth();
  let uid: string;
  try {
    const cred = await createUserWithEmailAndPassword(provisioning, email, randomPassword());
    await updateProfile(cred.user, { displayName });
    uid = cred.user.uid;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "auth/email-already-in-use") {
      throw new Error(
        `${email} already has a login. Ask them to sign in once: they will then appear in this list as "Waiting for access" and you can grant their rights.`
      );
    }
    if (code === "auth/operation-not-allowed") {
      throw new Error("Email/password sign-in is turned off in Firebase Authentication. Turn it on in the Firebase console.");
    }
    throw err;
  } finally {
    await signOut(provisioning).catch(() => undefined);
  }

  const profile = {
    uid,
    displayName,
    email,
    role: input.role,
    permissions: storedPermissions(input.role, input.permissions),
    active: true,
    createdAt: serverTimestamp(),
    createdBy: adminUid,
  };
  await setDoc(doc(getDb(), "users", uid), profile);
  await sendPasswordEmail(email);
  return { kind: "invited", profile: { ...profile, createdAt: new Date().toISOString() } };
}

/** Changes a person's name, access level and rights. */
export async function updatePerson(uid: string, patch: Pick<PersonInput, "displayName" | "role" | "permissions">): Promise<void> {
  if (!patch.displayName.trim()) throw new Error("Enter the person's name.");
  await updateDoc(doc(getDb(), "users", uid), {
    displayName: patch.displayName.trim(),
    role: patch.role,
    permissions: storedPermissions(patch.role, patch.permissions),
  });
}

/** Blocks a person from the app immediately. Their history is kept. */
export async function removePerson(uid: string, adminUid: string): Promise<void> {
  if (uid === adminUid) throw new Error("You can't remove your own access.");
  await updateDoc(doc(getDb(), "users", uid), { active: false, removedAt: serverTimestamp(), removedBy: adminUid });
}

/** Gives a removed (or waiting) person their access back. */
export async function restorePerson(uid: string): Promise<void> {
  await updateDoc(doc(getDb(), "users", uid), { active: true, removedAt: deleteField(), removedBy: deleteField() });
}

/** Default rights for an access level, for pre-filling forms. */
export function presetPermissions(role: UserRole): Permission[] {
  return [...ROLE_PRESETS[role]];
}
