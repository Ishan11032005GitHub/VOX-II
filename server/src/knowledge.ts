// Turns uploaded files into searchable chunks, and searches them (BM25) for the agent's search_knowledge tool.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import type { KnowledgeDoc } from "./store.js";

const require = createRequire(import.meta.url);
export const SUPPORTED = [".txt", ".md", ".csv", ".tsv", ".json", ".pdf"];
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const CHUNK = 900;

export function extension(name: string) { const m = /\.[a-z0-9]+$/i.exec(name); return m ? m[0].toLowerCase() : ""; }

function parseDelimited(text: string, sep: string): string[] {
  // Small CSV parser with quotes. Each row becomes "column: value; ..." so every chunk stands on its own.
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  if (!header) return [];
  return body.map((r) => header.map((h, i) => (r[i] ?? "").trim() ? `${h.trim() || `column ${i + 1}`}: ${r[i].trim()}` : "").filter(Boolean).join("; "));
}

function flattenJson(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => (v && typeof v === "object" && !Array.isArray(v) ? [Object.entries(v).map(([k, x]) => `${k}: ${typeof x === "object" ? JSON.stringify(x) : x}`).join("; ")] : flattenJson(v, `${path}[${i}]`)));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => flattenJson(v, path ? `${path}.${k}` : k));
  return value === null || value === undefined || value === "" ? [] : [`${path}: ${value}`];
}

/** Extracts records (rows / paragraphs) from an uploaded file. */
export async function extractRecords(name: string, data: Buffer): Promise<string[]> {
  const ext = extension(name);
  if (!SUPPORTED.includes(ext)) throw new Error(`Unsupported file type. Use ${SUPPORTED.join(", ")}.`);
  let text: string;
  if (ext === ".pdf") {
    const pdfParse = require("pdf-parse/lib/pdf-parse.js") as (b: Buffer) => Promise<{ text: string }>;
    text = (await pdfParse(data)).text;
  } else text = data.toString("utf8").replace(/^﻿/, "");
  if (ext === ".csv") return parseDelimited(text, ",");
  if (ext === ".tsv") return parseDelimited(text, "\t");
  if (ext === ".json") { try { return flattenJson(JSON.parse(text)); } catch { throw new Error("That JSON file could not be read."); } }
  return text.split(/\n\s*\n/).map((p) => p.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
}

/** Packs records into ~900-character chunks without splitting a record unless it is itself too long. */
export function chunkRecords(records: string[]): string[] {
  const chunks: string[] = []; let current = "";
  for (const rec of records) {
    const pieces = rec.length > CHUNK ? rec.match(new RegExp(`[\\s\\S]{1,${CHUNK}}(?=\\s|$)|[\\s\\S]{1,${CHUNK}}`, "g")) ?? [rec] : [rec];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 1 > CHUNK) { chunks.push(current); current = ""; }
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function buildDoc(name: string, data: Buffer): Promise<KnowledgeDoc> {
  const records = await extractRecords(name, data);
  const chunks = chunkRecords(records);
  if (!chunks.length) throw new Error("No readable text found in that file.");
  return { id: randomUUID(), name: name.replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 120), type: extension(name).slice(1), chars: chunks.join("").length, uploadedAt: new Date().toISOString(), chunks };
}

const tokenize = (s: string) => s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu)?.filter((t) => t.length > 1) ?? [];

/** BM25 search over every chunk of every document. */
export function searchKnowledge(docs: KnowledgeDoc[], query: string, limit = 5) {
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const all = docs.flatMap((d) => d.chunks.map((text) => ({ doc: d.name, text, tokens: tokenize(text) })));
  if (!all.length) return [];
  const avg = all.reduce((s, c) => s + c.tokens.length, 0) / all.length;
  const df = new Map<string, number>();
  for (const c of all) for (const t of new Set(c.tokens)) if (q.includes(t)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.4, b = 0.75;
  return all.map((c) => {
    const tf = new Map<string, number>(); for (const t of c.tokens) if (q.includes(t)) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const t of q) {
      const f = tf.get(t); if (!f) continue;
      const idf = Math.log(1 + (all.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.tokens.length / avg));
    }
    return { doc: c.doc, text: c.text, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(({ doc, text, score }) => ({ source: doc, text, score: +score.toFixed(2) }));
}

/** Short overview for the system prompt: what files exist plus the start of the dataset (small datasets fit whole). */
export function knowledgeBrief(docs: KnowledgeDoc[], budget = 6000) {
  if (!docs.length) return "";
  const total = docs.reduce((s, d) => s + d.chars, 0);
  const names = docs.map((d) => `${d.name} (${d.type}, ${d.chunks.length} sections)`).join("; ");
  if (total <= budget) return `Files: ${names}\n\nFull dataset:\n${docs.map((d) => `### ${d.name}\n${d.chunks.join("\n")}`).join("\n\n")}`;
  return `Files: ${names}. The dataset is large: call search_knowledge for any specific question about it.`;
}
