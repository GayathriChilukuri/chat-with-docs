"use client";
import { useState } from "react";
import { api } from "@/lib/api";

export function AuthForm({ onDone }: { onDone: (email: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ user: { email: string } }>(`/auth/${mode}`, { method: "POST", json: { email, password } });
      onDone(r.user.email);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-full flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-stone-200 bg-white p-8 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold">Chat with your documents</h1>
          <p className="mt-1 text-sm text-stone-500">Private to your account. Every answer shows where it came from.</p>
        </div>
        <label className="block text-sm">
          <span className="text-stone-700">Email</span>
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 outline-none focus:border-stone-900" />
        </label>
        <label className="block text-sm">
          <span className="text-stone-700">Password</span>
          <input type="password" required minLength={8} autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 outline-none focus:border-stone-900" />
          {mode === "signup" && <span className="mt-1 block text-xs text-stone-500">At least 8 characters.</span>}
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button disabled={busy} className="w-full rounded-lg bg-stone-900 py-2 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "One moment…" : mode === "signup" ? "Create account" : "Sign in"}
        </button>
        <button type="button" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }} className="w-full text-center text-sm text-stone-600 underline">
          {mode === "login" ? "New here? Create an account" : "Already have an account? Sign in"}
        </button>
      </form>
    </main>
  );
}
