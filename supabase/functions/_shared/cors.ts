// Shared CORS + JSON response helpers for all FinJournal OS Edge Functions.
//
// The allowed origin comes from the ALLOWED_ORIGIN function secret
// (set it to your GitHub Pages URL, e.g. https://yourname.github.io).
// If the secret is not set we fall back to "*" so first-time setup works;
// tighten it once your site URL is known. Note: these functions are
// protected by JWT verification, so "*" does not expose data by itself.

export function corsHeaders(req: Request): Record<string, string> {
  const allowed = Deno.env.get("ALLOWED_ORIGIN") ?? "*";
  const origin = req.headers.get("Origin") ?? "";
  // If ALLOWED_ORIGIN is a specific origin, only echo it back for that origin.
  const allowOrigin = allowed === "*" ? "*" : origin === allowed ? origin : allowed;
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-market-cron-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

/** Returns a Response for the OPTIONS preflight, or null to continue. */
export function handleOptions(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }
  return null;
}

export function json(
  req: Request,
  body: unknown,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export function errorJson(
  req: Request,
  status: number,
  error: string,
  message?: string,
): Response {
  return json(req, { ok: false, error, ...(message ? { message } : {}) }, status);
}
