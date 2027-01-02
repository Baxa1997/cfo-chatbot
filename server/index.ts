import "./env.ts"; // First, because other modules read process.env when they load.
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Responder } from "./ai.ts";
import { createApp } from "./app.ts";
import { Auth } from "./auth.ts";
import { Cfo } from "./cfo.ts";
import { Chat } from "./chat.ts";
import { Db } from "./db.ts";
import { LocalEmbedder, MODEL } from "./embed.ts";
import { Evals } from "./evals.ts";
import { KnowledgeIndex } from "./rag.ts";
import { seedSample } from "./seed.ts";
import { Telegram } from "./telegram.ts";

const port = Number(process.env.PORT) || 3000;
const dataDir = process.env.DATA_DIR || "./data";
const db = new Db(dataDir);
const index = new KnowledgeIndex(
  db,
  process.env.SEARCH_BY_MEANING === "0" ? undefined : new LocalEmbedder(MODEL, join(dataDir, "models")),
);
const responder = new Responder(index);
const chat = new Chat(db, responder);
const telegram = new Telegram(db, chat, {
  apiUrl: process.env.TELEGRAM_API_URL,
  publicUrl: process.env.PUBLIC_URL,
});
const cfo = new Cfo(db, index, { apis: process.env.CFO_APIS, knowledgeApi: process.env.CFO_KNOWLEDGE_API });

if (process.env.SEED_SAMPLE !== "0" && !db.get("SELECT id FROM assistants LIMIT 1")) {
  seedSample(db);
}

const app = createApp({
  db,
  index,
  responder,
  chat,
  telegram,
  cfo,
  evals: new Evals(db, index, responder),
  auth: new Auth(db, process.env.ADMIN_PASSWORD),
  secureCookie: process.env.PUBLIC_URL?.startsWith("https://"),
  trustProxy: process.env.TRUST_PROXY === "1",
});

index.start();
telegram.startAll();
cfo.start();

app.use("*", serveStatic({ root: "./dist" }));
app.get("*", serveStatic({ path: "./dist/index.html" }));

serve({ fetch: app.fetch, port }, () => {
  console.log(`CFO chatbot: http://localhost:${port}`);
  if (!responder.live) {
    console.log("Demo mode: no Claude credentials found, see .env.example.");
  }
});
