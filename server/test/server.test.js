import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { twilioSignature } from "../dist/phone.js";

const PORT = 3911, BASE = `http://localhost:${PORT}`, ADMIN = "test-admin-token-123", TW = "twilio-secret";
let proc;
test.before(async () => {
  proc = spawn(process.execPath, ["dist/index.js"], { env: { ...process.env, PORT: String(PORT), ADMIN_TOKEN: ADMIN, DATA_DIR: mkdtempSync(join(tmpdir(), "voxii-")), GEMINI_API_KEY: "x", TWILIO_AUTH_TOKEN: TW, PUBLIC_URL: BASE, TWILIO_PHONE_NUMBER: "+15550100", CLIENT_ORIGIN: BASE }, stdio: "pipe" });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("server did not start");
});
test.after(() => proc.kill());
const admin = (path, init = {}) => fetch(BASE + path, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${ADMIN}` } });

test("admin requires the token", async () => {
  assert.equal((await fetch(`${BASE}/api/admin/settings`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/settings`, { headers: { Authorization: "Bearer wrong-token-xyz" } })).status, 401);
  assert.equal((await admin("/api/admin/settings")).status, 200);
});

test("company picks the agent, sets purpose, uploads a dataset; the public side follows", async () => {
  let r = await admin("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "Sulafat", companyName: "Jeevan Niti", purpose: "Front desk.", agent2: "x" }) });
  assert.equal((await r.json()).settings.agent, "Sulafat");
  r = await admin("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "Nobody" }) });
  assert.equal((await r.json()).settings.agent, "Sulafat"); // invalid agent ignored
  r = await admin("/api/admin/knowledge", { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent("faq.csv") }, body: "Question,Answer\nOpening hours,10am to 7pm Monday to Saturday\nRefund policy,Full refund within 7 days\n" });
  assert.equal(r.status, 200); assert.equal((await r.json()).knowledge[0].name, "faq.csv");
  const agent = await (await fetch(`${BASE}/api/agent`)).json();
  assert.deepEqual([agent.agent, agent.companyName, agent.phoneNumber], ["Sulafat", "Jeevan Niti", "+15550100"]);
  const hits = await (await fetch(`${BASE}/api/knowledge/search`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: "what are your opening hours" }) })).json();
  assert.match(hits.results[0].text, /10am to 7pm/);
  r = await admin("/api/admin/knowledge", { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": "evil.exe" }, body: "MZ" });
  assert.equal(r.status, 400);
});

test("Twilio webhook: rejects bad signatures, answers good ones with a one-time stream key", async () => {
  const params = { CallSid: "CA1", From: "+15550001", To: "+15550100" };
  let r = await fetch(`${BASE}/twilio/voice`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": "bad" }, body: new URLSearchParams(params) });
  assert.equal(r.status, 403);
  r = await fetch(`${BASE}/twilio/voice`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": twilioSignature(TW, `${BASE}/twilio/voice`, params) }, body: new URLSearchParams(params) });
  const xml = await r.text();
  assert.equal(r.status, 200);
  assert.match(xml, /<Connect><Stream url="ws:\/\/localhost:3911\/twilio\/stream"><Parameter name="key" value="[\w-]{20,}"\/>/);
});

test("media stream without a valid key is hung up", async () => {
  const ws = new WebSocket(`ws://localhost:${PORT}/twilio/stream`);
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ event: "start", start: { streamSid: "MZ1", customParameters: { key: "forged" } } }));
  await new Promise((resolve, reject) => { ws.on("close", resolve); setTimeout(() => reject(new Error("not closed")), 3000); });
});

test("phone line can be switched off by the company", async () => {
  await admin("/api/admin/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phoneEnabled: false }) });
  const params = { CallSid: "CA2" };
  const r = await fetch(`${BASE}/twilio/voice`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": twilioSignature(TW, `${BASE}/twilio/voice`, params) }, body: new URLSearchParams(params) });
  assert.match(await r.text(), /not taking calls/);
});

test("outbound calls are admin-only, validated and require Twilio account configuration", async () => {
  let r = await fetch(`${BASE}/api/admin/calls`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "+919876543210", purpose: "Confirm an appointment" }) });
  assert.equal(r.status, 401);
  r = await admin("/api/admin/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "9876543210", purpose: "Confirm an appointment" }) });
  assert.equal(r.status, 400);
  r = await admin("/api/admin/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "+919876543210", purpose: "Confirm an appointment" }) });
  assert.equal(r.status, 503);
});
