import test from "node:test";
import assert from "node:assert/strict";
import { mulawToPcm, pcmToMulaw, twilioToGemini, GeminiToTwilio } from "../dist/phoneAudio.js";
import { extractRecords, chunkRecords, searchKnowledge, knowledgeBrief, buildDoc } from "../dist/knowledge.js";
import { normalizeOutboundNumber, twilioSignature } from "../dist/phone.js";
import { buildSessionConfig } from "../dist/config.js";

test("mu-law encode/decode round-trips within G.711 quantisation", () => {
  for (const s of [0, 100, -100, 1000, -5000, 12000, -32000]) {
    const back = mulawToPcm(pcmToMulaw(s));
    assert.ok(Math.abs(back - s) <= Math.max(16, Math.abs(s) * 0.07), `${s} -> ${back}`);
  }
});

test("phone audio: 8 kHz in becomes 16 kHz PCM; 24 kHz out becomes 8 kHz with level kept", () => {
  const mu = Buffer.alloc(160, pcmToMulaw(4000));
  assert.equal(Buffer.from(twilioToGemini(mu.toString("base64")), "base64").length, 160 * 2 * 2);
  const enc = new GeminiToTwilio();
  const tone = new Int16Array(2400); for (let i = 0; i < tone.length; i++) tone[i] = Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / 24000));
  const b64 = Buffer.from(tone.buffer).toString("base64");
  enc.convert(b64); const out = enc.convert(b64);
  assert.equal(out.length, 800);
  const pcm = [...out].map(mulawToPcm), rms = Math.sqrt(pcm.reduce((s, v) => s + v * v, 0) / pcm.length);
  assert.ok(rms > 5000 && rms < 6400, `rms ${rms}`); // 8000/sqrt(2) ≈ 5657
});

test("CSV rows become self-contained records; search finds the right one", async () => {
  const csv = 'Service,Price,Duration\n"Kundli reading",₹999,45 min\nMarriage matching,₹1499,60 min\n"Career report, detailed",₹1999,PDF\n';
  const records = await extractRecords("services.csv", Buffer.from(csv));
  assert.deepEqual(records[0], "Service: Kundli reading; Price: ₹999; Duration: 45 min");
  assert.equal(records[2], "Service: Career report, detailed; Price: ₹1999; Duration: PDF");
  const doc = await buildDoc("services.csv", Buffer.from(csv));
  const hits = searchKnowledge([doc], "how much is marriage matching");
  assert.match(hits[0].text, /Marriage matching; Price: ₹1499/);
  assert.match(knowledgeBrief([doc]), /Full dataset/);
});

test("large text is chunked and only the brief goes in the prompt", async () => {
  const text = Array.from({ length: 400 }, (_, i) => `Policy ${i}: refunds within ${i} days for plan ${i}.`).join("\n\n");
  const doc = await buildDoc("policies.md", Buffer.from(text));
  assert.ok(doc.chunks.length > 10 && doc.chunks.every((c) => c.length <= 900));
  assert.match(knowledgeBrief([doc]), /call search_knowledge/);
  assert.match(searchKnowledge([doc], "plan 237 refunds")[0].text, /Policy 237/);
});

test("unsupported files and bad JSON are rejected", async () => {
  await assert.rejects(extractRecords("x.exe", Buffer.from("MZ")), /Unsupported/);
  await assert.rejects(extractRecords("x.json", Buffer.from("{oops")), /JSON/);
});

test("Twilio signature matches Twilio's documented example", () => {
  const sig = twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2",
    { CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" });
  assert.equal(sig, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
});

test("outbound calls require a valid international E.164 number", () => {
  assert.equal(normalizeOutboundNumber("+91 98765-43210"), "+919876543210");
  assert.equal(normalizeOutboundNumber("9876543210"), null);
  assert.equal(normalizeOutboundNumber("911"), null);
  assert.equal(normalizeOutboundNumber("+0123456789"), null);
});

test("company context: purpose, dataset tool, phone variant without browser tools", () => {
  const web = buildSessionConfig("Sulafat", { companyName: "Jeevan Niti", purpose: "Book consultations.", hasKnowledge: true, knowledge: "Files: a.csv", channel: "web" });
  const text = web.systemInstruction.parts[0].text;
  assert.match(text, /Your name is Sulafat/); assert.match(text, /You work for Jeevan Niti/); assert.match(text, /Book consultations\./);
  const names = web.tools[0].functionDeclarations.map((f) => f.name);
  assert.ok(names.includes("search_knowledge") && !names.includes("ask_agent") && !names.includes("choose_agent"));
  const phone = buildSessionConfig("Charon", { channel: "phone", hasKnowledge: true, liveNews: false });
  const p = phone.tools[0].functionDeclarations.map((f) => f.name);
  assert.ok(!p.some((n) => n.startsWith("browser_")) && !p.includes("open_on_device") && p.includes("search_knowledge"));
  assert.equal(phone.tools.length, 1); // no Google Search when live news is off
  assert.match(phone.systemInstruction.parts[0].text, /real phone call/);
  assert.equal(phone.inputAudioTranscription, undefined);
});
