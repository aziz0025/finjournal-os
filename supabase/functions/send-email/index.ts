// send-email — notification + report emails for FinJournal OS.
//
// Request body (JSON):
//   { "kind": "admin_new_request" }                       new user -> all admins
//   { "kind": "approval",  "user_id": "<uuid>" }          admin -> that user
//   { "kind": "rejection", "user_id": "<uuid>" }          admin -> that user
//   { "kind": "report", "subject": "...", "html": "...",
//     "text": "...", "attachment_base64": "...",          caller -> own email
//     "attachment_filename": "report.pdf" }               (attachment optional)
//
// Security rules:
//  - Recipients ALWAYS come from the profiles table, never from the client.
//    (Report email goes to the caller's own registered email only.)
//  - admin_new_request can only be sent by a user about themselves.
//  - approval / rejection can only be sent by an approved admin.
//  - If RESEND_API_KEY is not set, returns a friendly
//    { ok:false, error:"email_not_configured" } instead of failing hard.
//
// Secrets used: RESEND_API_KEY, EMAIL_FROM (e.g. "FinJournal OS <noreply@yourdomain.com>")

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  getCaller,
  isUuid,
  loadProfile,
  readJson,
  serviceClient,
  writeAudit,
} from "../_shared/supabase.ts";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;background:#0b1220;padding:24px">
  <div style="max-width:560px;margin:0 auto;background:#111a2e;border:1px solid #1e2a44;border-radius:8px;padding:28px;color:#e6edf7">
    <h1 style="font-size:20px;margin:0 0 16px;color:#2dd4bf">FinJournal OS</h1>
    <h2 style="font-size:16px;margin:0 0 12px">${escapeHtml(title)}</h2>
    <div style="font-size:14px;line-height:1.6">${bodyHtml}</div>
  </div></body></html>`;
}

interface OutgoingEmail {
  to: string[];
  subject: string;
  html: string;
  text?: string;
  attachmentBase64?: string;
  attachmentFilename?: string;
}

async function sendViaResend(email: OutgoingEmail): Promise<{ ok: boolean; status: number }> {
  const apiKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const from = Deno.env.get("EMAIL_FROM") ?? "FinJournal OS <onboarding@resend.dev>";
  const payload: Record<string, unknown> = {
    from,
    to: email.to,
    subject: email.subject,
    html: email.html,
  };
  if (email.text) payload.text = email.text;
  if (email.attachmentBase64 && email.attachmentFilename) {
    payload.attachments = [
      { filename: email.attachmentFilename, content: email.attachmentBase64 },
    ];
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  // Drain the body so the connection can close cleanly; never echo it back
  // to the client (it may contain provider details).
  await res.text().catch(() => "");
  return { ok: res.ok, status: res.status };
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
    const callerProfile = await loadProfile(svc, caller.id);
    if (!callerProfile) return errorJson(req, 403, "no_profile", "Profile not found.");

    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");
    const kind = typeof body.kind === "string" ? body.kind : "";

    // Friendly result when email is not set up yet — the app keeps working.
    if (!Deno.env.get("RESEND_API_KEY")) {
      return json(req, {
        ok: false,
        error: "email_not_configured",
        message: "Email is not set up yet. Ask the admin to add the RESEND_API_KEY secret.",
      });
    }

    let email: OutgoingEmail | null = null;

    if (kind === "admin_new_request") {
      // A new user notifying admins about THEMSELVES only.
      const { data: admins, error } = await svc
        .from("profiles")
        .select("email")
        .eq("role", "admin")
        .eq("status", "approved");
      if (error) return errorJson(req, 500, "lookup_failed");
      const recipients = (admins ?? [])
        .map((a: { email: string }) => a.email)
        .filter((e: string) => typeof e === "string" && e.includes("@"));
      if (recipients.length === 0) {
        return json(req, { ok: false, error: "no_admins", message: "No admin email found." });
      }
      const who = callerProfile.name
        ? `${escapeHtml(callerProfile.name)} (${escapeHtml(callerProfile.email)})`
        : escapeHtml(callerProfile.email);
      email = {
        to: recipients,
        subject: "FinJournal OS: new account request",
        html: page("New account request",
          `<p>${who} has registered and verified their email.</p>
           <p>Open FinJournal OS, go to the Admin panel, and approve or reject the request.</p>`),
        text: `${callerProfile.email} has registered and verified their email. Open FinJournal OS -> Admin panel to approve or reject.`,
      };
    } else if (kind === "approval" || kind === "rejection") {
      if (callerProfile.role !== "admin" || callerProfile.status !== "approved") {
        return errorJson(req, 403, "forbidden", "Admin access required.");
      }
      if (!isUuid(body.user_id)) {
        return errorJson(req, 400, "invalid_user_id", "A valid user_id is required.");
      }
      const target = await loadProfile(svc, body.user_id);
      if (!target) return errorJson(req, 404, "user_not_found");
      email = kind === "approval"
        ? {
            to: [target.email],
            subject: "FinJournal OS: your account is approved",
            html: page("Welcome to FinJournal OS",
              `<p>Your account has been approved.</p>
               <p>You can now sign in with ${escapeHtml(target.email)} and start using FinJournal OS.</p>`),
            text: "Your FinJournal OS account has been approved. You can now sign in.",
          }
        : {
            to: [target.email],
            subject: "FinJournal OS: account request update",
            html: page("Account request update",
              `<p>Your account request was not approved.</p>
               <p>If you believe this is a mistake, please contact the person who invited you.</p>`),
            text: "Your FinJournal OS account request was not approved. Please contact the person who invited you.",
          };
    } else if (kind === "report") {
      if (callerProfile.status !== "approved") {
        return errorJson(req, 403, "forbidden", "Your account is not approved yet.");
      }
      const subject = typeof body.subject === "string" && body.subject.trim()
        ? body.subject.trim().slice(0, 200)
        : "FinJournal OS report";
      const htmlBody = typeof body.html === "string" ? body.html.slice(0, 500_000) : "";
      const textBody = typeof body.text === "string" ? body.text.slice(0, 100_000) : "";
      if (!htmlBody && !textBody) {
        return errorJson(req, 400, "empty_report", "The report is empty.");
      }
      // Optional PDF attachment (base64). Capped at ~7 MB of base64 text.
      let attachmentBase64: string | undefined;
      let attachmentFilename: string | undefined;
      if (typeof body.attachment_base64 === "string" && body.attachment_base64) {
        if (body.attachment_base64.length > 7_000_000) {
          return errorJson(req, 400, "attachment_too_large",
            "The report file is too large to email. Download it instead.");
        }
        if (!/^[A-Za-z0-9+/=\s]+$/.test(body.attachment_base64)) {
          return errorJson(req, 400, "invalid_attachment");
        }
        attachmentBase64 = body.attachment_base64;
        const rawName = typeof body.attachment_filename === "string"
          ? body.attachment_filename
          : "finjournal-report.pdf";
        attachmentFilename = rawName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) ||
          "finjournal-report.pdf";
      }
      email = {
        // Always the caller's OWN registered email — never client-supplied.
        to: [callerProfile.email],
        subject,
        html: htmlBody || page("Your report", `<pre>${escapeHtml(textBody)}</pre>`),
        text: textBody || undefined,
        attachmentBase64,
        attachmentFilename,
      };
    } else {
      return errorJson(req, 400, "unknown_kind",
        "kind must be admin_new_request, approval, rejection or report.");
    }

    const result = await sendViaResend(email);
    if (!result.ok) {
      return json(req, {
        ok: false,
        error: "send_failed",
        message: "The email could not be sent. Check the Resend setup and EMAIL_FROM secret.",
      }, 502);
    }

    await writeAudit(svc, caller.id, `email_${kind}`, {
      recipients: email.to.length,
      subject: email.subject,
    });
    return json(req, { ok: true, kind, recipients: email.to.length });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
