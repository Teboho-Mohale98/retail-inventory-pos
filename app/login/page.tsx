"use client";

// ---------------------------------------------------------------------------
// app/login/page.tsx
//
// Sign in, or get a "choose / reset your password" email. There is no public
// sign-up: admins add people in Settings → People. The one exception is a
// brand-new workspace with no admin yet, which offers "Set up StockPulse" to
// create the first admin account.
// ---------------------------------------------------------------------------

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createUserWithEmailAndPassword, updateProfile } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { useAuth } from "@/hooks/useAuth";
import { login, logout, sendPasswordEmail } from "@/lib/auth";
import { getAuthService, getDb, isFirebaseConfigured } from "@/lib/firebase";
import { StockPulseLogo } from "@/components/StockPulseLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type Mode = "signin" | "forgot" | "setup";

export default function LoginPage() {
  const { user, loading, error: authError } = useAuth();
  const router = useRouter();

  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);

  useEffect(() => {
    if (user && !loading) router.replace("/dashboard");
  }, [user, loading, router]);

  // Brand-new workspace (no first admin yet)? Offer setup instead of sign-up.
  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    getDoc(doc(getDb(), "settings", "bootstrap"))
      .then((snap) => setNeedsSetup(!snap.exists()))
      .catch(() => setNeedsSetup(false));
  }, []);

  const envError = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
    ? null
    : "Firebase is not configured. Create `.env.local` from `.env.example` and restart `npm run dev`.";
  const effectiveError = envError ?? error ?? (authError ? authError.message : null);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setInfo(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      if (mode === "signin") {
        await login(email, password);
      } else if (mode === "forgot") {
        await sendPasswordEmail(email);
        setInfo(`If ${email.trim()} has a StockPulse account, a link to choose a new password is on its way. Check spam too.`);
      } else {
        // First admin: the profile + bootstrap marker are created by useAuth
        // on first sign-in (lib/auth.ts › provisionMissingProfile).
        const cred = await createUserWithEmailAndPassword(getAuthService(), email.trim(), password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      setError(decodeFirebaseError(code, err instanceof Error ? err.message : "Authentication failed."));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;

  const copy: Record<Mode, { title: string; description: string; button: string }> = {
    signin: { title: "Sign in", description: "Use the email your admin added you with.", button: "Sign in" },
    forgot: { title: "Set or reset your password", description: "We'll email you a link to choose a password.", button: "Email me a link" },
    setup: { title: "Set up StockPulse", description: "Create the first admin account. After this, admins add everyone else in Settings.", button: "Create admin account" },
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <StockPulseLogo className="h-12 w-12" />
          <h1 className="text-2xl font-bold">StockPulse</h1>
          <p className="text-sm text-muted-foreground">Real-time inventory and point of sale.</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{copy[mode].title}</CardTitle>
            <CardDescription>{copy[mode].description}</CardDescription>
          </CardHeader>
          <CardContent>
            {effectiveError && (
              <Alert variant="destructive" className="mb-4">
                <AlertTitle>Unable to continue</AlertTitle>
                <AlertDescription>{effectiveError}</AlertDescription>
              </Alert>
            )}
            {info && (
              <Alert className="mb-4">
                <AlertTitle>Check your email</AlertTitle>
                <AlertDescription>{info}</AlertDescription>
              </Alert>
            )}

            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              {mode === "setup" && (
                <div className="space-y-2">
                  <Label htmlFor="name">Your name</Label>
                  <Input id="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} required autoComplete="name" />
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" required autoComplete="email" />
              </div>

              {mode !== "forgot" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">Password</Label>
                    {mode === "signin" && (
                      <button type="button" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => switchMode("forgot")}>
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={6}
                    autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  />
                </div>
              )}

              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? "Please wait…" : copy[mode].button}
              </Button>

              {mode !== "signin" && (
                <button type="button" className="w-full text-center text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => switchMode("signin")}>
                  Back to sign in
                </button>
              )}
            </form>
          </CardContent>
        </Card>

        <p className="mt-4 text-center text-xs text-muted-foreground">
          {user ? (
            <button className="underline" onClick={() => void logout()}>
              Signed in — sign out to switch
            </button>
          ) : needsSetup && mode !== "setup" ? (
            <button className="underline" onClick={() => switchMode("setup")}>
              New workspace? Set up StockPulse
            </button>
          ) : (
            "No account? Ask your StockPulse admin to add you."
          )}
        </p>
      </div>
    </div>
  );
}

function decodeFirebaseError(code: string | undefined, fallback: string): string {
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Incorrect email or password. New here? Use \"Forgot password?\" to set yours from your invite.";
    case "auth/email-already-in-use":
      return "An account already exists for this email — sign in instead.";
    case "auth/weak-password":
      return "Password must be at least 6 characters.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "Network is offline — check your connection.";
    default:
      return fallback;
  }
}
