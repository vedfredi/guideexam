import React, { useState } from "react";
import { signInWithPopup } from "firebase/auth";
import { Database, Lock, ShieldCheck } from "lucide-react";
import { auth, BOOTSTRAPPED_ADMIN_EMAIL, googleProvider } from "../firebase";

interface AuthGateProps {
  authError?: string | null;
}

export const AuthGate: React.FC<AuthGateProps> = ({ authError }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : "Google sign-in was cancelled or blocked.";
      if (msg.includes("popup-closed-by-user")) {
        setError("Sign-in popup was closed. Click the button again to sign in.");
      } else if (msg.includes("popup-blocked")) {
        setError(
          "Your browser blocked the sign-in popup. Please allow popups for this site and try again."
        );
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-7 shadow-sm flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <div className="inline-flex items-center gap-2 text-xs font-mono font-semibold text-slate-600 uppercase tracking-wider">
            <ShieldCheck className="w-4 h-4 text-slate-900" />
            <span>JEE Physics Ingestion Portal</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 font-display tracking-tight">
            Sign in with Google
          </h1>
          <p className="text-xs text-slate-500 leading-relaxed">
            Your team accounts, chapter assignments, live workspace drafts,
            activity history, and generated{" "}
            <code className="font-mono">.xlsx</code> +{" "}
            <code className="font-mono">.zip</code> question sets are saved
            permanently in Firebase Firestore.
          </p>
        </div>

        {(error || authError) && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
            {error || authError}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-xl transition-colors cursor-pointer"
        >
          <Lock className="w-4 h-4" />
          <span>
            {loading ? "Signing in with Google..." : "Continue with Google"}
          </span>
        </button>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-[11px] text-slate-600 flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-800">
            <Database className="w-3.5 h-3.5 text-emerald-700" />
            <span>Automatic Role &amp; Cloud Sync</span>
          </div>
          <p>
            <strong>Portal Admin:</strong> Sign in with{" "}
            <code className="font-mono text-slate-800">
              {BOOTSTRAPPED_ADMIN_EMAIL}
            </code>{" "}
            (or any promoted Admin email) to manage team members, bulk-assign
            chapters, and view all shared work.
          </p>
          <p>
            <strong>Team Contributors:</strong> Sign in with your Google account
            to appear in the Admin Team Directory, work on assigned chapters,
            and share completed sets instantly.
          </p>
        </div>
      </div>
    </div>
  );
};
