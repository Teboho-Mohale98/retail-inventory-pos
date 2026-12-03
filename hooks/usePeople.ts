// ---------------------------------------------------------------------------
// hooks/usePeople.ts
//
// Live list of everyone with a StockPulse profile, for Settings → People.
// Only admins can read other people's profiles (firestore.rules).
// ---------------------------------------------------------------------------

"use client";

import { useEffect, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { getDb, isFirebaseConfigured } from "@/lib/firebase";
import { profileFromData } from "@/lib/auth";
import type { UserProfile } from "@/lib/types";

export function usePeople(enabled: boolean) {
  const [people, setPeople] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!enabled || !isFirebaseConfigured()) {
      setLoading(false);
      return;
    }
    return onSnapshot(
      collection(getDb(), "users"),
      (snap) => {
        setPeople(snap.docs.map((d) => profileFromData(d.id, d.data())));
        setLoading(false);
        setError(null);
      },
      (err) => {
        setError(err instanceof Error ? err : new Error("Could not load people."));
        setLoading(false);
      }
    );
  }, [enabled]);

  return { people, loading, error };
}
