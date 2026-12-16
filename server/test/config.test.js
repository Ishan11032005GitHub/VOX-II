import test from "node:test";
import assert from "node:assert/strict";
import { MODEL, MODEL_ID, SESSION_CONFIG, TOKEN_SETUP_CONSTRAINTS, buildSessionConfig, agentInstructions } from "../dist/config.js";

test("token constraints lock the model and the company agent's voice", () => {
  assert.equal(MODEL_ID, `models/${MODEL}`);
  assert.deepEqual(TOKEN_SETUP_CONSTRAINTS, {
    model: MODEL_ID,
    generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Charon" } } } }
  });
});

test("calls are not transcribed", () => {
  assert.equal(SESSION_CONFIG.inputAudioTranscription, undefined);
  assert.equal(SESSION_CONFIG.outputAudioTranscription, undefined);
});

test("agent sounds like a human executive and never talks about Vox, other agents or being a model", () => {
  const text = agentInstructions("Sulafat", { companyName: "Jeevan Niti" });
  assert.match(text, /You are Sulafat, a customer executive at Jeevan Niti/);
  assert.match(text, /Never mention Vox, other agents, AI models/);
  assert.match(text, /Never sound like ChatGPT/);
  assert.match(text, /Jeevan Niti se Sulafat baat kar rahi hoon/);
  assert.match(text, /Never claim to be human/);
  assert.match(text, /punchline lands/i);
  assert.match(text, /does not make it a news query/i);
  assert.doesNotMatch(text, /JARVIS|butler|Charon, Algieba/);
  assert.match(agentInstructions("Puck", {}), /Hello! Puck baat kar raha hoon/);
});

test("company agent gets only company tools (no browser, device or timer tools)", () => {
  const names = buildSessionConfig("Kore", { hasKnowledge: true }).tools[0].functionDeclarations.map((f) => f.name);
  assert.deepEqual(names.sort(), ["get_latest_news", "remember_user_name", "search_knowledge", "set_reply_language"]);
  const group = buildSessionConfig("Kore", { allowGroup: true }).tools[0].functionDeclarations.map((f) => f.name);
  assert.ok(group.includes("ask_agent") && group.includes("dismiss_agent"));
});
