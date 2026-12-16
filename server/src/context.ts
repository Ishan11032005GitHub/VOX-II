// Session context for the company-chosen agent, shared by web and phone sessions.
import { allDocs, getSettings } from "./store.js";
import { knowledgeBrief, searchKnowledge } from "./knowledge.js";
import { fetchLatestNews } from "./news.js";
import { fetchWeather } from "./weather.js";
import type { CompanyContext } from "./config.js";

export function companyContext(channel: "web" | "phone"): CompanyContext {
  const s = getSettings(), docs = allDocs();
  return { companyName: s.companyName, purpose: s.purpose, greeting: s.greeting, knowledge: knowledgeBrief(docs), hasKnowledge: docs.length > 0, allowGroup: s.allowGroup, liveNews: s.liveNews, channel };
}

/** Tools the server runs itself (phone calls have no browser to run them). */
export async function runServerTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  try {
    if (name === "search_knowledge") {
      const results = searchKnowledge(allDocs(), String(args.query ?? ""));
      return { results, note: results.length ? undefined : "Nothing in the company dataset matches. Say you'll need to check rather than guessing." };
    }
    if (name === "get_weather") return await fetchWeather(args.place);
    if (name === "get_latest_news") {
      if (!getSettings().liveNews) return { error: "Live news is turned off." };
      return await fetchLatestNews({ query: args.query, language: args.language, country: args.country });
    }
    if (name === "set_reply_language") return { ok: true, language: String(args.language ?? "auto") };
    if (name === "remember_user_name") return { ok: true, name: String(args.name ?? "").slice(0, 40), note: "Remembered for this call." };
    return { error: `${name} isn't available on phone calls.` };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Tool failed." };
  }
}
