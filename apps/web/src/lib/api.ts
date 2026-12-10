export interface Doc {
  id: number;
  name: string;
  version: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  warnings: string[];
  pages: number | null;
  chunks: number;
  bytes: number;
  replacing: boolean;
}
export interface Citation {
  n: number;
  documentId: number;
  docName: string;
  version: number;
  loc: string;
  quote: string;
}
export interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  answerable?: number | null;
  citations: Citation[];
  stale: boolean;
}
export interface ConvSummary {
  id: number;
  title: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Something went wrong.");
  return data as T;
}
