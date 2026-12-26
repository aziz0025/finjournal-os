// ai-assistant — analysis of the caller's OWN data summary (v12.1.0).
//
// Request body (JSON):
//   { "summary": "..." | {...}, "question": "..." }   summary is built by
//     the frontend from the signed-in user's own records only.
//   Optional per-request user key (never stored, never logged):
//   { "user_api_key": "...", "ai_base_url": "https://...", "ai_model": "..." }
//
// Behaviour, in order:
//   1. Server secret AI_API_KEY (AI_BASE_URL / AI_MODEL optional), or the
//      caller's own user_api_key, calls an OpenAI-compatible provider.
//   2. With no key at all — or if the provider is unreachable — it returns
//      an OFFLINE summary built deterministically from the provided numbers
//      only ({ ok:true, mode:"offline", answer }). It never invents numbers
//      and honours a requested list format, matching Ubuntu.
// The API key never reaches other users; the frontend only sends a summary
// of the signed-in user's own numbers and receives text back.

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

/**
 * Offline answer: restates only what the summary contains, in the format
 * the user asked for (list/bullets when requested, otherwise short lines).
 */
function offlineAnswer(lines: string[], question: string): string {
  const wantsNumbered =
    /\b(numbered|numerical|ordered)\b[^.]*\blist\b|\blist\b[^.]*\b(numbered|1\.\s*2\.)/i
      .test(question);
  const wantsList = wantsNumbered ||
    /\b(list|bullet|bullets|points|itemi[sz]e)\b/i.test(question);
  const shown = lines.slice(0, 30);
  const intro = question
    ? "Offline summary (no AI provider configured) — based only on your own data summary:"
    : "Offline summary of your own data (no AI provider configured):";
  const body = wantsNumbered
    ? shown.map((l, i) => `${i + 1}. ${l}`).join("\n")
    : wantsList
    ? shown.map((l) => `- ${l}`).join("\n")
    : shown.join("\n");
  const more = lines.length > shown.length
    ? `\n(+${lines.length - shown.length} more lines in your summary)`
    : "";
  return `${intro}\n${body}${more}\n\n` +
    "These are your recorded numbers only; nothing was estimated. " +
    "Add an AI_API_KEY secret (or your own API key in Settings) for written analysis.";
}

/** Only https provider URLs, no IP literals / internal hostnames (SSRF guard). */
function safeBaseUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    if (url.username || url.password) return null;
    if (
      host === "localhost" || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".lan") ||
      host.endsWith(".home") || /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      host.includes(":") || !host.includes(".")
    ) return null;
    return raw.replace(/\/+$/, "");
  } catch {
    return null;
  }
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

    // Key choice: caller's own per-request key first, then server secret.
    const userKey = typeof body.user_api_key === "string" && body.user_api_key.trim()
      ? body.user_api_key.trim()
      : (typeof body.api_key === "string" && body.api_key.trim()
        ? body.api_key.trim()
        : "");
    const apiKey = userKey || Deno.env.get("AI_API_KEY") || "";

    if (!apiKey) {
      return json(req, {
        ok: true,
        mode: "offline",
        configured: false,
        answer: offlineAnswer(lines, question),
      });
    }

    // A caller-chosen provider address is honoured ONLY together with
    // the caller's own key. The server's AI_API_KEY is sent to the
    // server-configured address and nowhere else (v13.20.3).
    const rawBase = userKey && typeof body.ai_base_url === "string" &&
        body.ai_base_url.trim()
      ? body.ai_base_url.trim()
      : (Deno.env.get("AI_BASE_URL") ?? "https://api.openai.com/v1");
    const baseUrl = safeBaseUrl(rawBase);
    if (!baseUrl) {
      return errorJson(req, 400, "invalid_ai_base_url",
        "AI base URL must be a public https:// address.");
    }
    const modelRaw = typeof body.ai_model === "string" && body.ai_model.trim()
      ? body.ai_model
      : typeof body.model === "string" && body.model.trim()
      ? body.model
      : "";
    const model = modelRaw
      ? modelRaw.trim().slice(0, 100)
      : (Deno.env.get("AI_MODEL") ?? "gpt-4o-mini");

    const wantsNumbered =
      /\b(numbered|numerical|ordered)\b[^.]*\blist\b/i.test(question);
    const wantsList = wantsNumbered ||
      /\b(list|bullet|bullets|points|itemi[sz]e)\b/i.test(question);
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
      wantsNumbered
        ? "The user asked for a numbered list: answer as a short numbered list (1. 2. 3.)."
        : wantsList
        ? "The user asked for a list: answer as a short bullet list."
        : "Answer in clear, simple English.",
      "This is general information, not financial advice; do not recommend",
      "specific trades or investments.",
    ].join(" ");

    const userPrompt = question
      ? `My data summary:\n${summary}\n\nMy question: ${question}`
      : `Please analyse my data summary:\n${summary}`;

    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        // Never follow a redirect to another address with the key.
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          // Current Claude models reject any temperature below 1.
          ...(/^claude-/i.test(model) ? {} : { temperature: 0.3 }),
        }),
      });
    } catch {
      // Provider unreachable: still answer from the user's own numbers.
      return json(req, {
        ok: true,
        mode: "offline",
        configured: true,
        warning: "ai_unreachable",
        answer: offlineAnswer(lines, question),
      });
    }

    if (!res.ok) {
      await res.text().catch(() => "");
      return json(req, {
        ok: true,
        mode: "offline",
        configured: true,
        warning: "ai_request_failed",
        answer: offlineAnswer(lines, question) +
          "\n\n(Note: the AI provider returned an error — check the API key and model name.)",
      });
    }

    const data = await res.json().catch(() => null) as
      | { choices?: Array<{ message?: { content?: string } }> }
      | null;
    const answer = data?.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      return json(req, {
        ok: true,
        mode: "offline",
        configured: true,
        warning: "ai_empty_response",
        answer: offlineAnswer(lines, question),
      });
    }

    return json(req, { ok: true, mode: "ai", configured: true, answer });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
