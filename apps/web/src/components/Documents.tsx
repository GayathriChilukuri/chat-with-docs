"use client";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Doc } from "@/lib/api";

const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export function Documents({ docs, reload }: { docs: Doc[]; reload: () => void }) {
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<number | null>(null);

  // Poll while anything is still being read.
  const busy = docs.some((d) => d.status === "processing");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(reload, 1500);
    return () => clearInterval(t);
  }, [busy, reload]);

  async function send(files: FileList | null, replaces?: number) {
    if (!files?.length) return;
    setUploading(true);
    setMsg(null);
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.append("file", f);
      if (replaces) fd.append("replaces", String(replaces));
      try {
        const r = await api<{ document: Doc }>("/documents", { method: "POST", body: fd });
        if (r.document.version > 1) setMsg({ kind: "info", text: `“${f.name}” is a newer version (v${r.document.version}). The old one is replaced once this one is ready.` });
      } catch (e) {
        setMsg({ kind: "error", text: `${f.name}: ${(e as ApiError).message}` });
      }
    }
    setUploading(false);
    reload();
  }

  async function remove(d: Doc) {
    if (!confirm(`Permanently delete “${d.name}”?\n\nThe file's text, its search index and any chat answers that quote it are erased. This can't be undone.`)) return;
    try {
      await api(`/documents/${d.id}`, { method: "DELETE" });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
    reload();
  }

  return (
    <section aria-label="Documents" className="flex h-full flex-col">
      <div className="p-4 pb-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Your documents</h2>
        <button onClick={() => fileRef.current?.click()} disabled={uploading} className="mt-3 w-full rounded-lg border border-dashed border-stone-400 bg-white py-3 text-sm text-stone-700 hover:border-stone-900 disabled:opacity-50">
          {uploading ? "Uploading…" : "+ Upload PDF, DOCX, TXT or MD"}
        </button>
        <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown" hidden onChange={(e) => { void send(e.target.files); e.target.value = ""; }} />
        <input ref={replaceRef} type="file" accept=".pdf,.docx,.txt,.md,.markdown" hidden onChange={(e) => { void send(e.target.files, replaceTarget.current ?? undefined); e.target.value = ""; }} />
        {msg && <p role={msg.kind === "error" ? "alert" : "status"} className={`mt-2 text-xs ${msg.kind === "error" ? "text-red-700" : "text-stone-600"}`}>{msg.text}</p>}
      </div>
      <ul className="flex-1 space-y-2 overflow-y-auto p-4 pt-2">
        {docs.length === 0 && <li className="text-sm text-stone-500">No documents yet. Upload one to start asking questions.</li>}
        {docs.map((d) => (
          <li key={d.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="break-all font-medium">{d.name}</span>
              <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-600">v{d.version}</span>
            </div>
            <div className="mt-1 text-xs text-stone-500">
              {d.status === "processing" && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="spinner inline-block h-3 w-3 rounded-full border-2 border-stone-300 border-t-stone-700" />
                  Reading{d.replacing ? " (replaces the earlier version when done)" : ""}…
                </span>
              )}
              {d.status === "ready" && <span>Ready · {d.pages ? `${d.pages} pages · ` : ""}{size(d.bytes)}</span>}
              {d.status === "failed" && <span className="text-red-700">Failed: {d.error}</span>}
            </div>
            {d.warnings.map((w, i) => (
              <p key={i} className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">⚠ {w}</p>
            ))}
            <div className="mt-2 flex gap-3 text-xs">
              {d.status === "ready" && (
                <button className="text-stone-600 underline" onClick={() => { replaceTarget.current = d.id; replaceRef.current?.click(); }}>
                  Upload new version
                </button>
              )}
              <button className="text-red-700 underline" onClick={() => remove(d)}>Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
