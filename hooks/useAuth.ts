// ---------------------------------------------------------------------------
// hooks/useAuth.ts
//
// React hook exposing authentication state, the signed-in person's Firestore
// profile and their rights. The profile is a live listener, so when an admin
// changes someone's rights or removes their access it applies on that
// person's screen immediately, without a refresh.
// ---------------------------------------------------------------------------

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { getAuthService, getDb, getFirebaseConfigError, isFirebaseConfigured } from "@/lib/firebase";
import { ensureBootstrapMarker, profileFromData, provisionMissingProfile } from "@/lib/auth";
import { effectivePermissions, isActiveAdmin } from "@/lib/permissions";
import type { Permission, UserProfile } from "@/lib/types";

export interface UseAuthState {
  /** Firebase Auth user (null when signed out / still loading). */
  user: User | null;
  /** Firestore profile with access level, rights and active flag. */
  profile: UserProfile | null;
  /** True until the session and profile have loaded. */
  loading: boolean;
  /** Non-fatal auth/profile error to surface to the UI. */
  error: Error | null;
  /** Active admin: every right plus Settings. */
  isAdmin: boolean;
  /** Whether the person has a right (always false when inactive). */
  can: (permission: Permission) => boolean;
  /** @deprecated use `can()`; kept for older call sites. */
  hasRole: (...roles: UserProfile["role"][]) => boolean;
}

export function useAuth(): UseAuthState {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      setError(new Error(getFirebaseConfigError() ?? "Firebase is not configured."));
      setLoading(false);
      return;
    }

    let unsubscribeProfile: (() => void) | null = null;
    let provisioning = false;

    const unsubscribeAuth = onAuthStateChanged(getAuthService(), (firebaseUser) => {
      unsubscribeProfile?.();
      unsubscribeProfile = null;
      setUser(firebaseUser);

      if (!firebaseUser) {
        setProfile(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      unsubscribeProfile = onSnapshot(
        doc(getDb(), "users", firebaseUser.uid),
        (snap) => {
          if (!snap.exists()) {
            // First sign-in with no profile: first person becomes admin,
            // anyone else waits for an admin to grant access.
            if (provisioning) return;
            provisioning = true;
            provisionMissingProfile({
              uid: firebaseUser.uid,
              displayName: firebaseUser.displayName ?? "",
              email: firebaseUser.email ?? "",
            })
              .catch((err) => {
                setError(err instanceof Error ? err : new Error("Could not set up your profile."));
                setLoading(false);
              })
              .finally(() => (provisioning = false));
            return;
          }
          const next = profileFromData(snap.id, snap.data());
          setProfile(next);
          setError(null);
          setLoading(false);
          if (isActiveAdmin(next)) void ensureBootstrapMarker(next.uid).catch(() => undefined);
        },
        (err) => {
          setError(err instanceof Error ? err : new Error("Failed to load your profile."));
          setLoading(false);
        }
      );
    });

    return () => {
      unsubscribeProfile?.();
      unsubscribeAuth();
    };
  }, []);

  const permissions = useMemo(() => effectivePermissions(profile), [profile]);
  const can = useCallback((permission: Permission) => permissions.has(permission), [permissions]);
  const hasRole = useCallback(
    (...roles: UserProfile["role"][]) => !!profile && profile.active && roles.includes(profile.role),
    [profile]
  );

  return { user, profile, loading, error, isAdmin: isActiveAdmin(profile), can, hasRole };
}
