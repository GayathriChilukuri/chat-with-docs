import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { lazyEmbedder } from "./embed.js";
import { pickLlm } from "./llm.js";
import { createApp } from "./app.js";

const config = loadConfig();
const db = openDb(config.dbPath);
const getEmbedder = lazyEmbedder(config);
const llm = pickLlm(config);
const { app } = createApp({ db, config, getEmbedder, llm });

// A document left "processing" by a crash can never finish; mark it so the user can retry.
db.prepare("UPDATE documents SET status = 'failed', error = 'Interrupted by a restart. Please upload it again.' WHERE status = 'processing'").run();

app.listen(config.port, () => {
  console.log(`API on http://localhost:${config.port}  llm=${llm.name}  embeddings=${config.embeddings}`);
  if (!llm.generative) console.warn("No LLM key set: answers fall back to extractive mode. Set GEMINI_API_KEY (free) or ANTHROPIC_API_KEY in .env.");
  void getEmbedder().then((e) => console.log(`embeddings ready: ${e?.name ?? "unavailable (keyword search only)"}`));
});
