import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL, VOICE_NAME, VOICES, buildSessionConfig, buildTokenConstraints } from "./config.js";
import { fetchLatestNews } from "./news.js";
import { fetchWeather } from "./weather.js";
import { agentSpeak, parseAgentRequest } from "./agents.js";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { addDoc, allDocs, getSettings, listDocs, loadStore, removeDoc, updateSettings } from "./store.js";
import { buildDoc, MAX_UPLOAD_BYTES, searchKnowledge, SUPPORTED } from "./knowledge.js";
import { attachPhone, phoneStatus, placeOutboundCall, twilioVoiceWebhook } from "./phone.js";
import { companyContext } from "./context.js";

loadStore();

const app = express();
const port = Number(process.env.PORT || 3001);
const origin = process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL || "http://localhost:5173";
const clientBuildPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../client/dist");
if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: { directives: { "connect-src": ["'self'", "wss://generativelanguage.googleapis.com"] } }
}));
app.use(cors({ origin, methods: ["GET", "POST"], allowedHeaders: ["Content-Type"] }));
app.use("/api/admin/knowledge", express.raw({ type: "application/octet-stream", limit: MAX_UPLOAD_BYTES }));
app.use(express.json({ limit: "64kb" }));
app.use("/twilio", express.urlencoded({ extended: false, limit: "64kb" }));

/* ---------- Company admin (Authorization: Bearer ADMIN_TOKEN) ---------- */
const adminLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many admin requests." } });
function isAdmin(req: express.Request) {
  const expected = process.env.ADMIN_TOKEN || "";
  const given = (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (expected.length < 12 || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
app.use("/api/admin", adminLimiter, (req, res, next) => {
  if (!process.env.ADMIN_TOKEN || process.env.ADMIN_TOKEN.length < 12) return res.status(503).json({ error: "Admin is disabled. Set ADMIN_TOKEN (12+ characters) on the server." });
  if (!isAdmin(req)) return res.status(401).json({ error: "Wrong admin token." });
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.get("/api/admin/settings", (_req, res) => res.json({ settings: getSettings(), voices: VOICES, phone: phoneStatus(), knowledge: listDocs(), supported: SUPPORTED }));
app.put("/api/admin/settings", (req, res) => res.json({ settings: updateSettings(req.body ?? {}) }));
app.post("/api/admin/knowledge", async (req, res) => {
  const name = decodeURIComponent(String(req.get("x-file-name") || ""));
  if (!name || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Send the file as the request body with an X-File-Name header." });
  try {
    const doc = await buildDoc(name, req.body);
    addDoc(doc);
    return res.json({ ok: true, knowledge: listDocs() });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : "Could not read that file." });
  }
});
app.delete("/api/admin/knowledge/:id", (req, res) => removeDoc(req.params.id) ? res.json({ ok: true, knowledge: listDocs() }) : res.status(404).json({ error: "Not found." }));
const outboundCallLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Outbound call limit reached. Try again later." } });
app.post("/api/admin/calls", outboundCallLimiter, async (req, res) => {
  try {
    return res.status(201).json(await placeOutboundCall(req.body?.to, req.body?.purpose));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not place the call.";
    const status = /not configured/i.test(message) ? 503 : /busy/i.test(message) ? 409 : 400;
    return res.status(status).json({ error: message });
  }
});

/* ---------- Public: the agent the company chose, and dataset search for web calls ---------- */
app.get("/api/agent", (_req, res) => {
  const s = getSettings();
  res.json({ agent: s.agent, gender: VOICES[s.agent].gender, style: VOICES[s.agent].style, companyName: s.companyName, allowGroup: s.allowGroup, liveNews: s.liveNews, phoneNumber: phoneStatus().number || null });
});
const knowledgeLimiter = rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many searches." } });
app.post("/api/knowledge/search", knowledgeLimiter, (req, res) => {
  const query = typeof req.body?.query === "string" ? req.body.query.slice(0, 300) : "";
  if (!query.trim()) return res.status(400).json({ error: "Missing query." });
  const results = searchKnowledge(allDocs(), query);
  res.json({ query, results, note: results.length ? undefined : "Nothing in the company dataset matches. Say you'll need to check rather than guessing." });
});

/* ---------- Phone (Twilio) ---------- */
app.post("/twilio/voice", twilioVoiceWebhook);

const tokenLimiter = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many session requests. Please wait a moment." } });

const newsLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many news requests." } });
app.get("/api/news", newsLimiter, async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    return res.json(await fetchLatestNews({ query: req.query.q, language: req.query.lang, country: req.query.country }));
  } catch (error) {
    console.error("News feed unavailable", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: "The news feed is unavailable right now.", detail: error instanceof Error ? error.message : undefined });
  }
});

app.get("/api/weather", newsLimiter, async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    return res.json(await fetchWeather(req.query.place));
  } catch (error) {
    console.error("Weather unavailable", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: "The weather service is unavailable right now." });
  }
});

const agentLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many agent requests. Please wait a moment." } });
app.post("/api/agents/speak", agentLimiter, async (req, res) => {
  if (!getSettings().allowGroup) return res.status(403).json({ error: "Group calls are turned off by the company." });
  if (req.get("origin") !== origin) return res.status(403).json({ error: "Origin not allowed." });
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "Server is missing GEMINI_API_KEY." });
  const request = parseAgentRequest(req.body);
  if (!request) return res.status(400).json({ error: "Invalid agent request." });
  try {
    return res.json(await agentSpeak(request, process.env.GEMINI_API_KEY));
  } catch (error) {
    console.error("Agent reply failed", error instanceof Error ? error.message : "unknown");
    return res.status(502).json({ error: `${request.agent} couldn't respond right now.` });
  }
});

app.get("/api/voices", (_req, res) => res.json({ default: VOICE_NAME, voices: VOICES }));

app.get("/api/health", (_req, res) => res.json({ ok: true, model: MODEL, timestamp: new Date().toISOString() }));

// Returns a single-use, short-lived token; the permanent Gemini API key stays on the server.
app.post("/api/realtime/token", tokenLimiter, async (req, res) => {
  if (req.get("origin") !== origin) return res.status(403).json({ error: "Origin not allowed." });
  if (req.body?.eligibilityConfirmed !== true) return res.status(403).json({ error: "Confirm the age, region, and data-use notice before starting." });
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "Server is missing GEMINI_API_KEY. Add it to the server environment." });

  const voice = getSettings().agent; // the company decides which agent talks
  try {
    const now = Date.now();
    const upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
      method: "POST",
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
        bidiGenerateContentSetup: buildTokenConstraints(voice)
      }),
      signal: AbortSignal.timeout(15_000)
    });
    const payload: any = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      console.error("Gemini token request failed", upstream.status, payload?.error?.status || "upstream_error");
      return res.status(502).json({ error: payload?.error?.message || "Could not create a Gemini Live token." });
    }
    if (typeof payload?.name !== "string" || !payload.name) {
      console.error("Gemini token response did not match the expected schema");
      return res.status(502).json({ error: "Gemini returned an unexpected token response." });
    }
    const s = getSettings();
    return res.json({ token: payload.name, model: MODEL, voice, companyName: s.companyName, greeting: s.greeting, setup: buildSessionConfig(voice, companyContext("web")) });
  } catch (error) {
    console.error("Gemini token service unavailable", error instanceof Error ? error.name : "unknown");
    return res.status(502).json({ error: "Gemini token service is unavailable. Try again." });
  }
});

app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));
app.use(express.static(clientBuildPath));
app.get("*", (_req, res) => res.sendFile(resolve(clientBuildPath, "index.html")));
const server = createServer(app);
attachPhone(server);
server.listen(port, () => console.log(`Voice agent API listening on http://localhost:${port}`));
