// ai-assistant — Claude answers about the caller's OWN data summary (v13.21.0).
//
// Request body (JSON): { "summary": "..." | {...}, "question": "..." }
//   The summary is built by the frontend from the signed-in user's own
//   records only.
//
// Secrets: AI_API_KEY (Claude API key), AI_MODEL (optional, default
//   claude-haiku-5-5). The key is sent to api.anthropic.com only and
//   never reaches a browser.
//
// There is no offline answer any more: when Claude cannot answer, the
// caller gets a clear error. Every answered question stores its token
// counts (never its text) in ai_usage for the Owner's Admin page.

import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  getCaller,
  loadProfile,
  rateLimitOk,
  readJson,
  serviceClient,
} from "../_shared/supabase.ts";

const MAX_SUMMARY_CHARS = 30_000;
const MAX_QUESTION_CHARS = 4_000; // Ubuntu AiChatIn limit
const DEFAULT_MODEL = "claude-haiku-5-5";

/** USD per 1M tokens [input, output], used only for the cost estimate. */
const PRICES: Record<string, [number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-6": [2, 10],
  "claude-sonnet-5-5": [2, 10],
  "claude-opus-5-6": [4, 20],
  "claude-opus-5-5": [4, 20],
};

const LANGUAGES: Record<string, string> = {
  en: "English",
  de: "German",
  fa: "Persian (Farsi/Dari)",
};

/** Flatten a summary object/text into "label: value" lines. */
function summaryLines(summary: unknown): string[] {
  if (typeof summary === "string") {
    return summary.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }
  if (summary && typeof summary === "object") {
    const lines: string[] = [];
    const walk = (value: unknown, prefix: string) => {
      if (value === null || value === undefined) return;
      if (Array.isArray(value)) {
        value.slice(0, 20).forEach((v, i) => walk(v, `${prefix}[${i + 1}]`));
      } else if (typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          walk(v, prefix ? `${prefix} ${k}` : k);
        }
      } else {
        lines.push(`${prefix}: ${String(value)}`);
      }
    };
    walk(summary, "");
    return lines;
  }
  return [];
}

/** A clear reason instead of an invented or offline answer. */
function aiError(req: Request, e: unknown): Response {
  const status = e instanceof Anthropic.APIError ? e.status : undefined;
  const detail = e instanceof Error ? e.message : "";
  console.error("claude request failed:", status ?? "no response");
  if (status === 402 || /credit balance/i.test(detail)) {
    return errorJson(req, 503, "ai_no_credit",
      "The AI credit is used up. The administrator needs to add credit in the Claude Console.");
  }
  if (status === 401 || status === 403) {
    return errorJson(req, 503, "ai_key_rejected",
      "Claude did not accept the API key. The administrator needs to check AI_API_KEY in the Supabase secrets.");
  }
  if (status === 404) {
    return errorJson(req, 503, "ai_model_unknown",
      "Claude does not know this model name. The administrator needs to check AI_MODEL in the Supabase secrets.");
  }
  if (status === 429 || (status !== undefined && status >= 500)) {
    return errorJson(req, 503, "ai_busy",
      "The AI is very busy right now. Please try again in a minute.");
  }
  if (status === undefined) {
    return errorJson(req, 504, "ai_unreachable",
      "The AI did not answer in time. Please try again.");
  }
  return errorJson(req, 502, "ai_request_failed",
    "The AI could not process this request. Please try again later.");
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") {
    return errorJson(req, 405, "method_not_allowed");
  }

  try {
    const svc = serviceClient();
    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");
    const profile = await loadProfile(svc, caller.id);
    if (!profile || profile.status !== "approved") {
      return errorJson(req, 403, "forbidden", "Your account is not approved yet.");
    }
    // Module bypass is owner/admin only (manager/support/user obey
    // their module toggles like everyone else).
    if (profile.role !== "owner" && profile.role !== "admin" &&
        profile.modules && profile.modules.ai === false) {
      return errorJson(req, 403, "module_disabled",
        "The AI module is disabled for your account. Ask the administrator.");
    }

    if (!rateLimitOk(`ai-assistant:${caller.id}`, 20, 60_000)) {
      return errorJson(req, 429, "rate_limited",
        "Too many AI requests in a short time. Please wait a minute.");
    }

    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");

    const lines = summaryLines(body.summary);
    const summary = lines.join("\n").slice(0, MAX_SUMMARY_CHARS);
    if (!summary) {
      return errorJson(req, 400, "empty_summary", "No data summary was provided.");
    }
    const question = typeof body.question === "string"
      ? body.question.trim().slice(0, MAX_QUESTION_CHARS)
      : (typeof body.message === "string"
        ? body.message.trim().slice(0, MAX_QUESTION_CHARS)
        : "");

    const apiKey = (Deno.env.get("AI_API_KEY") ?? "").trim();
    if (!apiKey) {
      return errorJson(req, 503, "ai_not_configured",
        "The AI assistant is not set up yet. The administrator needs to add the Claude API key.");
    }
    const modelSecret = (Deno.env.get("AI_MODEL") ?? "").trim();
    const model = /^claude-/.test(modelSecret) ? modelSecret : DEFAULT_MODEL;

    const systemPrompt = [
      "You are the FinJournal OS assistant, a careful personal-finance and",
      "manual Forex trading journal analyst.",
      "Analyse ONLY the summary of the signed-in user's own data provided below.",
      "Never invent numbers that are not in the summary. If something is missing, say so.",
      "You have no access to other users' data and must never claim otherwise.",
      "Give clear, practical observations: income vs expenses, savings, budgets,",
      "debts, and trading performance (win rate, risk, drawdown) when present.",
      "Debt movement is reported as received, paid and net separately; never",
      "present debt as a negative value.",
      question
        ? "Always answer in the language of the user's question, even though the summary is in English. Use simple, everyday words."
        : `Answer in simple ${LANGUAGES[profile.language ?? "en"] ?? "English"}.`,
      "Keep the answer short. Use plain paragraphs and simple lists only:",
      "no tables, no headings, no bold text.",
      "This is general information, not financial advice; do not recommend",
      "specific trades or investments.",
    ].join(" ");

    const userPrompt = question
      ? `My data summary:\n${summary}\n\nMy question: ${question}`
      : `Please analyse my data summary:\n${summary}`;

    const claude = new Anthropic({
      apiKey,
      baseURL: "https://api.anthropic.com",
      timeout: 40_000,
      maxRetries: 1,
    });
    let reply;
    try {
      reply = await claude.messages.create({
        model,
        max_tokens: 6000,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
    } catch (e) {
      return aiError(req, e);
    }

    // Count the tokens first: they are billed even without a usable answer.
    const input = (reply.usage.input_tokens ?? 0) +
      (reply.usage.cache_creation_input_tokens ?? 0) +
      (reply.usage.cache_read_input_tokens ?? 0);
    const output = reply.usage.output_tokens ?? 0;
    const price = PRICES[model];
    const { error: usageError } = await svc.from("ai_usage").insert({
      user_id: caller.id,
      model,
      input_tokens: input,
      output_tokens: output,
      cost_usd: price ? (input * price[0] + output * price[1]) / 1_000_000 : null,
    });
    // The answer is still delivered, e.g. before upgrade-v13.21.0.sql.
    if (usageError) console.error("ai_usage not recorded:", usageError.code);

    const answer = reply.content
      .map((block) => block.type === "text" ? block.text : "")
      .join("").trim();
    if (reply.stop_reason === "refusal" || !answer) {
      return errorJson(req, 502, "ai_no_answer",
        "The AI could not answer this question. Please ask it in a different way.");
    }
    return json(req, { ok: true, mode: "ai", configured: true, answer });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
