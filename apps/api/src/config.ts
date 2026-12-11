export interface Config {
  port: number;
  dataDir: string;
  dbPath: string;
  webOrigins: string[];
  secureCookies: boolean;
  llmProvider: "anthropic" | "gemini" | "none";
  geminiKey: string | null;
  geminiModel: string;
  anthropicKey: string | null;
  model: string;
  embeddings: "local" | "gemini" | "fake";
  maxUploadBytes: number;
  maxPages: number;
  maxDocsPerUser: number;
  maxQuestionChars: number;
  rateLimits: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = env.DATA_DIR ?? "./data";
  return {
    port: Number(env.API_PORT ?? 4000),
    dataDir,
    dbPath: env.DB_PATH ?? `${dataDir}/app.db`,
    webOrigins: (env.WEB_ORIGIN ?? "http://localhost:3000").split(",").map((s) => s.trim()),
    secureCookies: env.NODE_ENV === "production",
    llmProvider:
      (env.LLM_PROVIDER as Config["llmProvider"] | undefined) ??
      (env.GEMINI_API_KEY?.trim() ? "gemini" : env.ANTHROPIC_API_KEY?.trim() ? "anthropic" : "none"),
    geminiKey: env.GEMINI_API_KEY?.trim() || null,
    geminiModel: env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
    anthropicKey: env.ANTHROPIC_API_KEY?.trim() || null,
    model: env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5",
    embeddings: env.EMBEDDINGS === "fake" ? "fake" : env.EMBEDDINGS === "gemini" ? "gemini" : "local",
    maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024,
    maxPages: Number(env.MAX_PAGES ?? 400),
    maxDocsPerUser: Number(env.MAX_DOCS_PER_USER ?? 100),
    maxQuestionChars: 2000,
    rateLimits: env.RATE_LIMIT !== "off",
  };
}
