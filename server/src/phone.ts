// Phone number support via Twilio. A call to the company's Twilio number hits POST /twilio/voice, which answers with
// TwiML that opens a bidirectional Media Stream to wss://<host>/twilio/stream. Each call is bridged server-side to
// Gemini Live with the company-chosen agent, its purpose and its dataset. Nothing is recorded or transcribed.
import type { Request, Response } from "express";
import type { Server, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { MODEL_ID, buildSessionConfig } from "./config.js";
import { getSettings } from "./store.js";
import { companyContext, runServerTool } from "./context.js";
import { GeminiToTwilio, twilioToGemini } from "./phoneAudio.js";

const GEMINI_WS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MAX_CALL_MS = Number(process.env.PHONE_MAX_CALL_MINUTES || 15) * 60_000;
const MAX_CONCURRENT = Number(process.env.PHONE_MAX_CONCURRENT_CALLS || 5);
type StreamGrant = { expires: number; outbound?: { to: string; purpose: string } };
const streamKeys = new Map<string, StreamGrant>(); // one-time keys handed to Twilio in the TwiML, valid 2 minutes
let activeCalls = 0;

const publicUrl = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]!));

export function phoneStatus() {
  const base = publicUrl();
  return {
    number: process.env.TWILIO_PHONE_NUMBER || "",
    configured: Boolean(process.env.TWILIO_AUTH_TOKEN && base && process.env.GEMINI_API_KEY),
    outboundConfigured: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER && base && process.env.GEMINI_API_KEY),
    signatureCheck: Boolean(process.env.TWILIO_AUTH_TOKEN),
    webhookUrl: base ? `${base}/twilio/voice` : "(set PUBLIC_URL)",
    enabled: getSettings().phoneEnabled,
    activeCalls
  };
}

/** Accept a human-formatted international number, but require a real E.164 destination. */
export function normalizeOutboundNumber(value: unknown) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s().-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

function createStreamGrant(outbound?: StreamGrant["outbound"]) {
  const key = randomBytes(18).toString("base64url");
  streamKeys.set(key, { expires: Date.now() + 120_000, outbound });
  for (const [k, grant] of streamKeys) if (grant.expires < Date.now()) streamKeys.delete(k);
  return key;
}

function streamTwiml(key: string) {
  const wsUrl = publicUrl().replace(/^http/, "ws") + "/twilio/stream";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${escapeXml(wsUrl)}"><Parameter name="key" value="${key}"/></Stream></Connect></Response>`;
}

/** Place a real outbound Twilio call. The selected company agent handles it after the media stream connects. */
export async function placeOutboundCall(toValue: unknown, purposeValue: unknown) {
  const to = normalizeOutboundNumber(toValue);
  const purpose = typeof purposeValue === "string" ? purposeValue.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 1000) : "";
  if (!to) throw new Error("Enter an international number in E.164 format, for example +919876543210.");
  if (!purpose) throw new Error("Describe why the agent is calling.");
  const sid = process.env.TWILIO_ACCOUNT_SID || "", token = process.env.TWILIO_AUTH_TOKEN || "", from = normalizeOutboundNumber(process.env.TWILIO_PHONE_NUMBER);
  if (!sid || !token || !from || !publicUrl() || !process.env.GEMINI_API_KEY) throw new Error("Outbound calling is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER, PUBLIC_URL and GEMINI_API_KEY.");
  if (activeCalls >= MAX_CONCURRENT) throw new Error("All agent phone lines are busy.");
  const key = createStreamGrant({ to, purpose });
  const body = new URLSearchParams({ To: to, From: from, Twiml: streamTwiml(key) });
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000)
  });
  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok || typeof payload?.sid !== "string") {
    streamKeys.delete(key);
    throw new Error(payload?.message || `Twilio rejected the call (${response.status}).`);
  }
  return { ok: true, callSid: payload.sid, to, status: payload.status || "queued" };
}

/** Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted POST params)). */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

function validTwilioRequest(req: Request) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return process.env.NODE_ENV !== "production"; // local testing only
  const given = req.get("x-twilio-signature") || "";
  const expected = twilioSignature(token, publicUrl() + req.originalUrl, (req.body ?? {}) as Record<string, string>);
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function twilioVoiceWebhook(req: Request, res: Response) {
  if (!validTwilioRequest(req)) return res.status(403).type("text/plain").send("Invalid signature");
  res.type("text/xml");
  const s = getSettings();
  if (!s.phoneEnabled || !process.env.GEMINI_API_KEY || activeCalls >= MAX_CONCURRENT) {
    const why = !s.phoneEnabled ? "This line is not taking calls right now." : "All our lines are busy. Please try again in a few minutes.";
    return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${escapeXml(why)}</Say><Hangup/></Response>`);
  }
  return res.send(streamTwiml(createStreamGrant()));
}

export function attachPhone(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url?.startsWith("/twilio/stream")) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => handleCall(ws));
  });
}

function handleCall(twilio: WebSocket) {
  let streamSid = "", gemini: WebSocket | null = null, ready = false, closed = false, triedWithoutOptional = false;
  let outbound: StreamGrant["outbound"];
  const encoder = new GeminiToTwilio();
  const timer = setTimeout(() => hangup("max call length"), MAX_CALL_MS);
  activeCalls++;

  function hangup(reason: string) {
    if (closed) return;
    closed = true; activeCalls = Math.max(0, activeCalls - 1); clearTimeout(timer);
    console.log(`[phone] call ended (${reason})`);
    try { gemini?.close(); } catch { /* ignore */ }
    try { twilio.close(); } catch { /* ignore */ }
  }
  const sendTwilio = (msg: unknown) => { if (twilio.readyState === WebSocket.OPEN) twilio.send(JSON.stringify(msg)); };
  const sendGemini = (msg: unknown) => { if (gemini?.readyState === WebSocket.OPEN) gemini.send(JSON.stringify(msg)); };

  function connectGemini(withOptional: boolean) {
    const s = getSettings();
    const setup: Record<string, unknown> = { ...buildSessionConfig(s.agent, companyContext("phone")), model: MODEL_ID };
    if (!withOptional) { delete setup.enableAffectiveDialog; delete setup.realtimeInputConfig; }
    const g = new WebSocket(`${GEMINI_WS}?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`);
    gemini = g; ready = false;
    g.on("open", () => g.send(JSON.stringify({ setup })));
    g.on("message", async (data) => {
      let ev: any; try { ev = JSON.parse(data.toString()); } catch { return; }
      if (ev.setupComplete) {
        ready = true;
        const direction = outbound
          ? `You placed this outbound call to ${outbound.to}${s.companyName ? ` on behalf of ${s.companyName}` : ""}. Introduce yourself immediately, say who you represent and plainly state why you are calling: ${outbound.purpose}. Ask if now is a good time. Never pretend they called you. If they decline, ask not to be called, or sound unwilling, apologise once, end politely and do not pressure them.`
          : (s.greeting ? `Start with exactly this greeting, in a natural voice: "${s.greeting}".` : `Greet the caller warmly${s.companyName ? ` on behalf of ${s.companyName}` : ""}, say your name, and ask how you can help.`);
        sendGemini({ clientContent: { turns: [{ role: "user", parts: [{ text: `(A phone call has just connected. ${direction} One or two short sentences.)` }] }], turnComplete: true } });
      }
      if (ev.toolCall?.functionCalls?.length) {
        const functionResponses = [];
        for (const call of ev.toolCall.functionCalls) {
          if (!call?.id || !call?.name) continue;
          const result = await runServerTool(call.name, call.args ?? {});
          functionResponses.push({ id: call.id, name: call.name, response: { result: JSON.stringify(result).slice(0, 24_000) } });
        }
        if (functionResponses.length) sendGemini({ toolResponse: { functionResponses } });
      }
      const c = ev.serverContent;
      if (!c) return;
      if (c.interrupted) sendTwilio({ event: "clear", streamSid }); // caller spoke over the agent: drop queued audio
      for (const part of c.modelTurn?.parts ?? []) {
        if (!part?.inlineData?.data || !streamSid) continue;
        const mu = encoder.convert(part.inlineData.data);
        for (let o = 0; o < mu.length; o += 160) sendTwilio({ event: "media", streamSid, media: { payload: mu.subarray(o, o + 160).toString("base64") } });
      }
    });
    g.on("close", (code, reason) => {
      if (closed || gemini !== g) return;
      const why = reason.toString();
      if (!ready && withOptional && !triedWithoutOptional && /affective|realtime_?input|activity|unknown name|invalid json|cannot find field/i.test(why)) {
        triedWithoutOptional = true; connectGemini(false); return; // model rejected optional fields: retry without them
      }
      console.error("[phone] Gemini closed", code, why.slice(0, 200));
      hangup("gemini closed");
    });
    g.on("error", (e) => console.error("[phone] Gemini error", e.message));
  }

  twilio.on("message", (data) => {
    let ev: any; try { ev = JSON.parse(data.toString()); } catch { return; }
    if (ev.event === "start") {
      const key = ev.start?.customParameters?.key, grant = key ? streamKeys.get(key) : undefined;
      if (!grant || grant.expires < Date.now()) { console.warn("[phone] rejected stream with missing or expired key"); return hangup("bad key"); }
      streamKeys.delete(key);
      outbound = grant.outbound;
      streamSid = ev.start.streamSid;
      console.log("[phone] call started");
      connectGemini(true);
    } else if (ev.event === "media" && ready && ev.media?.payload) {
      sendGemini({ realtimeInput: { audio: { data: twilioToGemini(ev.media.payload), mimeType: "audio/pcm;rate=16000" } } });
    } else if (ev.event === "stop") hangup("caller hung up");
  });
  twilio.on("close", () => hangup("twilio closed"));
  twilio.on("error", () => hangup("twilio error"));
}
