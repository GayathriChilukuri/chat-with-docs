"use client";
import { useEffect, useRef, useState } from "react";
import { api, type Citation, type Message } from "@/lib/api";

/** Plain-text rendering only: no markdown, no HTML, no auto-links, so a document can't smuggle in a link or image. */
function AnswerText({ text, citations, onPick }: { text: string; citations: Citation[]; onPick: (n: number) => void }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((p, i) => {
        const m = /^\[(\d+)\]$/.exec(p);
        if (!m) return <span key={i}>{p}</span>;
        const n = Number(m[1]);
        return citations.some((c) => c.n === n) ? (
          <button key={i} onClick={() => onPick(n)} className="mx-0.5 rounded bg-stone-900 px-1.5 text-xs font-medium text-white align-baseline hover:bg-stone-700" aria-label={`Show source ${n}`}>{n}</button>
        ) : <span key={i}>{p}</span>;
      })}
    </p>
  );
}

function AssistantMessage({ m }: { m: Message }) {
  const [open, setOpen] = useState<number | null>(null);
  const refused = m.answerable === 0;
  return (
    <div className={`rounded-2xl border p-4 text-sm ${refused ? "border-amber-200 bg-amber-50" : "border-stone-200 bg-white"}`}>
      {m.stale && <p className="mb-2 rounded bg-stone-100 px-2 py-1 text-xs text-stone-700">Based on an earlier version of a document that has since been replaced. Ask again for an up-to-date answer.</p>}
      {refused && <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-800">Not in your documents</p>}
      <AnswerText text={m.content} citations={m.citations} onPick={(n) => setOpen(open === n ? null : n)} />
      {m.citations.length > 0 && (
        <ol className="mt-3 space-y-1.5 border-t border-stone-100 pt-3">
          {m.citations.map((c) => (
            <li key={c.n} className="text-xs">
              <button onClick={() => setOpen(open === c.n ? null : c.n)} className="flex w-full items-center gap-2 text-left text-stone-700 hover:text-stone-950" aria-expanded={open === c.n}>
                <span className="rounded bg-stone-900 px-1.5 text-white">{c.n}</span>
                <span className="font-medium">{c.docName}</span>
                <span className="text-stone-500">v{c.version} · {c.loc}</span>
                <span className="ml-auto text-stone-400">{open === c.n ? "hide" : "show quote"}</span>
              </button>
              {open === c.n && <blockquote className="mt-1.5 whitespace-pre-wrap rounded border-l-2 border-stone-400 bg-stone-50 px-3 py-2 text-stone-700">{c.quote}</blockquote>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function Chat({ conversationId, hasDocs, onCreated, onAnswered, generative }: { conversationId: number | null; hasDocs: boolean; onCreated: (id: number) => void; onAnswered: () => void; generative: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const skipLoad = useRef<number | null>(null);

  useEffect(() => {
    setError("");
    if (conversationId == null) return void setMessages([]);
    if (skipLoad.current === conversationId) return void (skipLoad.current = null);
    api<{ messages: Message[] }>(`/conversations/${conversationId}`).then((r) => setMessages(r.messages)).catch((e) => setError(e.message));
  }, [conversationId]);

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    const question = q.trim();
    if (!question || busy) return;
    setBusy(true);
    setError("");
    try {
      let id = conversationId;
      if (id == null) {
        id = (await api<{ conversation: { id: number } }>("/conversations", { method: "POST" })).conversation.id;
        skipLoad.current = id;
        onCreated(id);
      }
      const r = await api<{ question: Message; answer: Message }>(`/conversations/${id}/messages`, { method: "POST", json: { question } });
      setMessages((m) => [...m, r.question, r.answer]);
      setQ("");
      onAnswered();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      {!generative && (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          No LLM key is set (<code>GEMINI_API_KEY</code> or <code>ANTHROPIC_API_KEY</code>), so answers are the best-matching passage copied word for word. Add a key in <code>.env</code> and restart for full answers.
        </p>
      )}
      <div className="flex-1 space-y-4 overflow-y-auto p-6">
        {messages.length === 0 && (
          <div className="mx-auto mt-16 max-w-md text-center text-stone-500">
            <p className="text-lg font-medium text-stone-800">{hasDocs ? "Ask anything about your documents" : "Upload a document to begin"}</p>
            <p className="mt-2 text-sm">Answers quote the exact passage they come from. If your documents don&apos;t say, you&apos;ll be told so rather than given a guess.</p>
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-2xl bg-stone-900 px-4 py-2.5 text-sm text-white">{m.content}</div>
          ) : (
            <div key={m.id} className="max-w-[90%]"><AssistantMessage m={m} /></div>
          ),
        )}
        {busy && <div className="text-sm text-stone-500">Searching your documents…</div>}
        <div ref={end} />
      </div>
      <form onSubmit={ask} className="border-t border-stone-200 bg-white p-4">
        {error && <p role="alert" className="mb-2 text-sm text-red-700">{error}</p>}
        <div className="flex gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={2000} placeholder="Ask a question about your documents…" aria-label="Question" className="flex-1 rounded-lg border border-stone-300 px-3 py-2.5 text-sm outline-none focus:border-stone-900" />
          <button disabled={busy || !q.trim()} className="rounded-lg bg-stone-900 px-5 text-sm font-medium text-white disabled:opacity-40">Ask</button>
        </div>
      </form>
    </div>
  );
}
