"use client";
import { useCallback, useEffect, useState } from "react";
import { api, type ConvSummary, type Doc } from "@/lib/api";
import { AuthForm } from "@/components/AuthForm";
import { Documents } from "@/components/Documents";
import { Chat } from "@/components/Chat";

export default function Home() {
  const [user, setUser] = useState<{ email: string } | null | undefined>(undefined);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [convs, setConvs] = useState<ConvSummary[]>([]);
  const [conv, setConv] = useState<number | null>(null);
  const [generative, setGenerative] = useState(true);

  const loadDocs = useCallback(() => api<{ documents: Doc[] }>("/documents").then((r) => setDocs(r.documents)).catch(() => {}), []);
  const loadConvs = useCallback(() => api<{ conversations: ConvSummary[] }>("/conversations").then((r) => setConvs(r.conversations)).catch(() => {}), []);

  useEffect(() => {
    api<{ user: { email: string } | null }>("/auth/me").then((r) => setUser(r.user)).catch(() => setUser(null));
    api<{ generative: boolean }>("/health").then((r) => setGenerative(r.generative)).catch(() => {});
  }, []);
  useEffect(() => {
    if (user) { void loadDocs(); void loadConvs(); }
  }, [user, loadDocs, loadConvs]);

  async function signOut() {
    await api("/auth/logout", { method: "POST" });
    setUser(null); setDocs([]); setConvs([]); setConv(null);
  }
  async function deleteAccount() {
    if (!confirm("Permanently delete your account, all documents and all chats? This can't be undone.")) return;
    await api("/account", { method: "DELETE" });
    setUser(null); setDocs([]); setConvs([]); setConv(null);
  }
  async function deleteConv(id: number) {
    if (!confirm("Delete this chat?")) return;
    await api(`/conversations/${id}`, { method: "DELETE" });
    if (conv === id) setConv(null);
    void loadConvs();
  }

  if (user === undefined) return <div className="p-8 text-sm text-stone-500">Loading…</div>;
  if (!user) return <AuthForm onDone={(email) => setUser({ email })} />;

  const refreshAll = () => { void loadDocs(); void loadConvs(); };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-stone-200 bg-white px-5 py-3">
        <h1 className="text-sm font-semibold">Chat with your documents</h1>
        <div className="flex items-center gap-4 text-xs text-stone-600">
          <span>{user.email}</span>
          <button onClick={signOut} className="underline">Sign out</button>
          <button onClick={deleteAccount} className="text-red-700 underline">Delete account</button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-80 shrink-0 border-r border-stone-200 bg-stone-50 md:block"><Documents docs={docs} reload={refreshAll} /></aside>
        <aside className="hidden w-56 shrink-0 flex-col border-r border-stone-200 bg-white lg:flex">
          <div className="p-3"><button onClick={() => setConv(null)} className="w-full rounded-lg border border-stone-300 py-2 text-sm hover:border-stone-900">+ New chat</button></div>
          <ul className="flex-1 overflow-y-auto px-2 pb-3">
            {convs.map((c) => (
              <li key={c.id} className={`group flex items-center rounded-md px-2 py-1.5 text-sm ${conv === c.id ? "bg-stone-100 font-medium" : "hover:bg-stone-50"}`}>
                <button className="flex-1 truncate text-left" onClick={() => setConv(c.id)}>{c.title}</button>
                <button aria-label="Delete chat" className="ml-1 hidden text-stone-400 hover:text-red-700 group-hover:block" onClick={() => deleteConv(c.id)}>×</button>
              </li>
            ))}
          </ul>
        </aside>
        <main className="min-w-0 flex-1">
          <Chat conversationId={conv} hasDocs={docs.some((d) => d.status === "ready")} generative={generative} onCreated={(id) => { setConv(id); void loadConvs(); }} onAnswered={() => void loadConvs()} />
        </main>
      </div>
      {/* Small screens: documents as a collapsible strip */}
      <details className="border-t border-stone-200 bg-stone-50 md:hidden">
        <summary className="px-4 py-2 text-sm">Documents ({docs.length})</summary>
        <div className="max-h-72 overflow-y-auto"><Documents docs={docs} reload={refreshAll} /></div>
      </details>
    </div>
  );
}
