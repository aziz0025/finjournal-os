// ai-assistant — OPTIONAL AI analysis of the caller's own data summary.
//
// Request body (JSON):
//   { "summary": "..." }                       text summary built by the
//                                              frontend from the caller's
//                                              OWN records only
//   { "summary": {...}, "question": "..." }    summary may also be an object
//
// Secrets (all optional):
//   AI_API_KEY   API key for an OpenAI-compatible provider.
//                Without it this returns { ok:false, error:"ai_not_configured" }.
//   AI_BASE_URL  Default https://api.openai.com/v1
//   AI_MODEL     Default gpt-4o-mini
//
// The API key never reaches the browser; the frontend only sends a summary
// of the signed-in user's own numbers and receives text back.

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  getCaller,
  loadProfile,
  readJson,
  serviceClient,
} from "../_shared/supabase.ts";

const MAX_SUMMARY_CHARS = 30_000;
const MAX_QUESTION_CHARS = 1_000;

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

    // Friendly result when AI is not set up — the rest of the app works.
    const apiKey = Deno.env.get("AI_API_KEY");
    if (!apiKey) {
      return json(req, {
        ok: false,
        error: "ai_not_configured",
        message: "The AI assistant is not set up. Ask the admin to add the AI_API_KEY secret.",
      });
    }

    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");

    let summary = "";
    if (typeof body.summary === "string") {
      summary = body.summary;
    } else if (body.summary && typeof body.summary === "object") {
      summary = JSON.stringify(body.summary);
    }
    summary = summary.trim().slice(0, MAX_SUMMARY_CHARS);
    if (!summary) {
      return errorJson(req, 400, "empty_summary", "No data summary was provided.");
    }
    const question = typeof body.question === "string"
      ? body.question.trim().slice(0, MAX_QUESTION_CHARS)
      : "";

    const baseUrl = (Deno.env.get("AI_BASE_URL") ?? "https://api.openai.com/v1")
      .replace(/\/+$/, "");
    const model = Deno.env.get("AI_MODEL") ?? "gpt-4o-mini";

    const systemPrompt = [
      "You are the FinJournal OS assistant, a careful personal-finance and",
      "manual Forex trading journal analyst.",
      "Analyse ONLY the summary of the signed-in user's own data provided below.",
      "Never invent numbers that are not in the summary. If something is missing, say so.",
      "You have no access to other users' data and must never claim otherwise.",
      "Give clear, practical observations: income vs expenses, savings, budgets,",
      "debts, and trading performance (win rate, risk, drawdown) when present.",
      "This is general information, not financial advice; do not recommend",
      "specific trades or investments. Answer in clear, simple English.",
    ].join(" ");

    const userPrompt = question
      ? `My data summary:\n${summary}\n\nMy question: ${question}`
      : `Please analyse my data summary:\n${summary}`;

    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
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
          temperature: 0.3,
        }),
      });
    } catch {
      return json(req, {
        ok: false,
        error: "ai_unreachable",
        message: "The AI service could not be reached. Please try again later.",
      }, 502);
    }

    if (!res.ok) {
      await res.text().catch(() => "");
      return json(req, {
        ok: false,
        error: "ai_request_failed",
        message: "The AI service returned an error. Check the AI secrets and model name.",
      }, 502);
    }

    const data = await res.json().catch(() => null) as
      | { choices?: Array<{ message?: { content?: string } }> }
      | null;
    const answer = data?.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      return json(req, {
        ok: false,
        error: "ai_empty_response",
        message: "The AI service returned an empty answer. Please try again.",
      }, 502);
    }

    return json(req, { ok: true, answer });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
