// Company settings and the uploaded knowledge dataset, persisted as JSON in DATA_DIR.
// On Render, attach a persistent disk and point DATA_DIR at it, or uploads are lost on redeploy.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isVoiceName, VOICE_NAME } from "./config.js";
import type { VoiceName } from "./config.js";

export type Settings = {
  agent: VoiceName;          // the one agent that talks to customers (web and phone)
  companyName: string;
  purpose: string;           // what the agent is for, written by the company
  greeting: string;          // optional first line on calls
  allowGroup: boolean;       // let the agent bring other agents into web calls
  liveNews: boolean;         // allow web news and Google Search
  phoneEnabled: boolean;
};

export type KnowledgeDoc = { id: string; name: string; type: string; chars: number; uploadedAt: string; chunks: string[] };

const DATA_DIR = resolve(process.env.DATA_DIR || "./data");
const SETTINGS_FILE = resolve(DATA_DIR, "settings.json");
const KNOWLEDGE_FILE = resolve(DATA_DIR, "knowledge.json");

export const DEFAULT_SETTINGS: Settings = {
  agent: VOICE_NAME, companyName: "", purpose: "", greeting: "", allowGroup: false, liveNews: true, phoneEnabled: true
};

let settings: Settings = { ...DEFAULT_SETTINGS };
let docs: KnowledgeDoc[] = [];

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return fallback; }
}
function writeJson(file: string, value: unknown) {
  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file); // atomic replace
}

export function loadStore() {
  settings = sanitizeSettings({ ...DEFAULT_SETTINGS, ...readJson<Partial<Settings>>(SETTINGS_FILE, {}) });
  docs = readJson<KnowledgeDoc[]>(KNOWLEDGE_FILE, []).filter((d) => d && Array.isArray(d.chunks));
}

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\u0000/g, "").trim().slice(0, max) : "");

export function sanitizeSettings(input: Partial<Settings> & Record<string, unknown>): Settings {
  return {
    agent: isVoiceName(input.agent) ? input.agent : settings.agent ?? VOICE_NAME,
    companyName: clip(input.companyName, 80),
    purpose: clip(input.purpose, 8000),
    greeting: clip(input.greeting, 300),
    allowGroup: input.allowGroup === true,
    liveNews: input.liveNews !== false,
    phoneEnabled: input.phoneEnabled !== false
  };
}

export const getSettings = () => settings;
export function updateSettings(patch: Record<string, unknown>) {
  settings = sanitizeSettings({ ...settings, ...patch } as Partial<Settings> & Record<string, unknown>);
  writeJson(SETTINGS_FILE, settings);
  return settings;
}

export const listDocs = () => docs.map(({ chunks, ...meta }) => ({ ...meta, chunkCount: chunks.length }));
export const allDocs = () => docs;
export function addDoc(doc: KnowledgeDoc) {
  docs = [...docs.filter((d) => d.name !== doc.name), doc]; // re-uploading a file with the same name replaces it
  writeJson(KNOWLEDGE_FILE, docs);
}
export function removeDoc(id: string) {
  const before = docs.length;
  docs = docs.filter((d) => d.id !== id);
  if (docs.length !== before) writeJson(KNOWLEDGE_FILE, docs);
  return docs.length !== before;
}
