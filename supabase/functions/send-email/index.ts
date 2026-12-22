// send-email — notification + report emails for FinJournal OS (v12.4.0).
//
// Request body (JSON):
//   { "kind": "admin_new_request" }        pending user -> owner/admins/managers
//   { "kind": "approval" | "rejection" | "blocked" | "activated" |
//             "role_changed" | "modules_changed", "user_id": "<uuid>" }
//                                          admin -> that user (manual resend;
//                                          admin-actions already emails these
//                                          automatically when it acts)
//   { "kind": "status" }                   approved owner/admin -> non-secret
//                                          config summary (no email sent)
//   { "kind": "test" }                     approved owner/admin -> own email
//                                          (Ubuntu email-test is admin-only)
//   { "kind": "report", "subject": "...", "html": "...", "text": "...",
//     "attachment_base64": "...", "attachment_filename": "report.pdf" }
//                                          approved caller -> OWN email only
//     Attachment aliases also accepted: "pdf_base64" / "pdf_filename", or
//     "attachment": { "filename": "...", "content_base64": "...",
//                     "content_type": "application/pdf" }.
//
// Security rules:
//  - Recipients ALWAYS come from the profiles table, never from the client.
//  - admin_new_request: only a not-yet-approved user about themselves;
//    recipients are approved owner/admin/manager accounts.
//  - Account notices + status + test: approved owner/admin only
//    (manager/support cannot read email settings or send test mail;
//    status decisions by a manager email automatically via
//    admin-actions).
//  - Report: approved caller, own registered email only, PDF attachment
//    validated (base64 shape, size cap, %PDF- magic for .pdf files).
//  - Unconfigured sender -> { ok:false, error:"email_not_configured" }.

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  accountNotice,
  type AccountNoticeKind,
  emailConfigured,
  EMAIL_NOT_CONFIGURED_MESSAGE,
  emailStatus,
  emailPage,
  escapeHtml,
  type OutgoingEmail,
  sendEmail,
  uiLanguage,
} from "../_shared/email.ts";
import {
  getCaller,
  isUuid,
  loadProfile,
  rateLimitOk,
  readJson,
  serviceClient,
  writeAudit,
} from "../_shared/supabase.ts";

const NOTICE_KINDS: AccountNoticeKind[] = [
  "approval",
  "rejection",
  "blocked",
  "activated",
  "role_changed",
  "modules_changed",
];

// ~7 MB of base64 text (about 5 MB of PDF) keeps the request well inside
// Edge Function and mailbox limits; larger reports should be downloaded.
const MAX_ATTACHMENT_BASE64 = 7_000_000;

function parseAttachment(
  body: Record<string, unknown>,
): { base64: string; filename: string; contentType: string } | "invalid" | null {
  const nested = (body.attachment && typeof body.attachment === "object" &&
      !Array.isArray(body.attachment))
    ? body.attachment as Record<string, unknown>
    : null;
  const base64 = typeof body.attachment_base64 === "string"
    ? body.attachment_base64
    : typeof body.pdf_base64 === "string"
    ? body.pdf_base64
    : typeof nested?.content_base64 === "string"
    ? nested.content_base64
    : typeof nested?.base64 === "string"
    ? nested.base64
    : "";
  if (!base64) return null;
  if (base64.length > MAX_ATTACHMENT_BASE64) return "invalid";
  const compact = base64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    return "invalid";
  }
  const rawName = typeof body.attachment_filename === "string"
    ? body.attachment_filename
    : typeof body.pdf_filename === "string"
    ? body.pdf_filename
    : typeof nested?.filename === "string"
    ? nested.filename
    : "finjournal-report.pdf";
  const filename = rawName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) ||
    "finjournal-report.pdf";
  const contentType = typeof nested?.content_type === "string" &&
      /^[\w.+-]+\/[\w.+-]+$/.test(nested.content_type)
    ? nested.content_type
    : filename.toLowerCase().endsWith(".pdf")
    ? "application/pdf"
    : "application/octet-stream";
  // A .pdf attachment must really be a PDF ("%PDF-" = JVBERi0 in base64).
  if (
    (contentType === "application/pdf" ||
      filename.toLowerCase().endsWith(".pdf")) &&
    !compact.startsWith("JVBERi0")
  ) {
    return "invalid";
  }
  return { base64: compact, filename, contentType };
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
    const kind = typeof body.kind === "string"
      ? (body.kind === "email_test" ? "test" : body.kind)
      : "";

    // Status reads send nothing, so they get their own, larger bucket:
    // refreshing the admin card must never eat the send allowance.
    const rateOk = kind === "status"
      ? rateLimitOk(`send-email-status:${caller.id}`, 60, 60_000)
      : rateLimitOk(`send-email:${caller.id}`, 20, 60_000);
    if (!rateOk) {
      return errorJson(req, 429, "rate_limited",
        "Too many emails in a short time. Please wait a minute.");
    }

    const isAdmin = (callerProfile.role === "owner" ||
        callerProfile.role === "admin") &&
      callerProfile.status === "approved";

    // Admin-only config summary. Answered even when email is NOT set up
    // (that is exactly what the admin card needs to show truthfully);
    // contains no secrets -- see emailStatus() in _shared/email.ts.
    if (kind === "status") {
      if (!isAdmin) {
        return errorJson(req, 403, "forbidden", "Admin access required.");
      }
      return json(req, { ok: true, kind: "status", ...emailStatus() });
    }

    // Clear result when email is not set up yet — the app keeps working.
    if (!emailConfigured()) {
      return json(req, {
        ok: false,
        error: "email_not_configured",
        message: EMAIL_NOT_CONFIGURED_MESSAGE,
      });
    }

    let email: OutgoingEmail | null = null;
    const extraEmails: OutgoingEmail[] = [];

    if (kind === "admin_new_request") {
      // A new user notifying admins about THEMSELVES only, and only while
      // their request is actually awaiting a decision.
      if (callerProfile.status !== "pending" &&
          callerProfile.status !== "unverified") {
        return errorJson(req, 403, "forbidden",
          "Only a user awaiting approval can send this notice.");
      }
      // Recipients grouped by their saved UI language (v13.17.3);
      // before the SQL upgrade there is no language column.
      let admins: { email: string; language?: string | null }[] | null = null;
      const withLanguage = await svc
        .from("profiles")
        .select("email,language")
        .in("role", ["owner", "admin", "manager"])
        .eq("status", "approved");
      if (!withLanguage.error) {
        admins = withLanguage.data as typeof admins;
      } else {
        const fallback = await svc
          .from("profiles")
          .select("email")
          .in("role", ["owner", "admin", "manager"])
          .eq("status", "approved");
        if (fallback.error) return errorJson(req, 500, "lookup_failed");
        admins = fallback.data as typeof admins;
      }
      const byLanguage = new Map<string, string[]>();
      for (const a of admins ?? []) {
        if (typeof a.email !== "string" || !a.email.includes("@")) continue;
        const lang = uiLanguage(a.language);
        byLanguage.set(lang, [...(byLanguage.get(lang) ?? []), a.email]);
      }
      if (byLanguage.size === 0) {
        return json(req, { ok: false, error: "no_admins", message: "No owner, admin or manager email found." });
      }
      const who = callerProfile.name
        ? `${escapeHtml(callerProfile.name)} (${escapeHtml(callerProfile.email)})`
        : escapeHtml(callerProfile.email);
      const copy = {
        en: {
          subject: "FinJournal OS: new account request awaiting approval",
          title: "New account request",
          body: `<p>${who} has registered and verified their email.</p>
           <p>Open FinJournal OS, go to the Admin panel, and approve or reject the request.</p>`,
          text: `${callerProfile.email} has registered and verified their email. Open FinJournal OS -> Admin panel to approve or reject.`,
        },
        de: {
          subject: "FinJournal OS: neue Kontoanfrage wartet auf Genehmigung",
          title: "Neue Kontoanfrage",
          body: `<p>${who} hat sich registriert und die E-Mail-Adresse verifiziert.</p>
           <p>Öffnen Sie FinJournal OS, gehen Sie zum Admin-Bereich und genehmigen oder lehnen Sie die Anfrage ab.</p>`,
          text: `${callerProfile.email} hat sich registriert und die E-Mail-Adresse verifiziert. Öffnen Sie FinJournal OS -> Admin-Bereich, um zu genehmigen oder abzulehnen.`,
        },
        fa: {
          subject: "FinJournal OS: درخواست حساب جدید در انتظار تأیید است",
          title: "درخواست حساب جدید",
          body: `<p>${who} ثبت‌نام کرده و ایمیل خود را تأیید کرده است.</p>
           <p>FinJournal OS را باز کنید، به بخش مدیریت بروید و درخواست را تأیید یا رد کنید.</p>`,
          text: `${callerProfile.email} ثبت‌نام کرده و ایمیل خود را تأیید کرده است. برای تأیید یا رد، FinJournal OS -> بخش مدیریت را باز کنید.`,
        },
      } as const;
      for (const [lang, recipients] of byLanguage) {
        const c = copy[lang as keyof typeof copy];
        const outgoing: OutgoingEmail = {
          to: recipients,
          subject: c.subject,
          html: emailPage(c.title, c.body, uiLanguage(lang)),
          text: c.text,
        };
        if (!email) email = outgoing;
        else extraEmails.push(outgoing);
      }
    } else if (kind === "test") {
      // Ubuntu email-test: admin only, always to the admin's OWN address.
      if (!isAdmin) {
        return errorJson(req, 403, "forbidden", "Admin access required.");
      }
      const lang = uiLanguage(callerProfile.language);
      const testCopy = {
        en: {
          subject: "FinJournal OS test email", title: "Test email",
          greeting: `Hello ${callerProfile.name || "Administrator"},`,
          body: "This is a test email from your FinJournal OS site. " +
            "If you received it, outgoing email is working.",
          text: "FinJournal OS test email: outgoing email is working.",
        },
        de: {
          subject: "FinJournal OS Test-E-Mail", title: "Test-E-Mail",
          greeting: `Hallo ${callerProfile.name || "Administrator"},`,
          body: "Dies ist eine Test-E-Mail von Ihrer FinJournal-OS-Website. " +
            "Wenn Sie sie erhalten haben, funktioniert der E-Mail-Versand.",
          text: "FinJournal OS Test-E-Mail: Der E-Mail-Versand funktioniert.",
        },
        fa: {
          subject: "ایمیل آزمایشی FinJournal OS", title: "ایمیل آزمایشی",
          greeting: `سلام ${callerProfile.name || "مدیر"}،`,
          body: "این یک ایمیل آزمایشی از سایت FinJournal OS شماست. " +
            "اگر آن را دریافت کرده‌اید، ارسال ایمیل کار می‌کند.",
          text: "ایمیل آزمایشی FinJournal OS: ارسال ایمیل کار می‌کند.",
        },
      }[lang];
      email = {
        to: [callerProfile.email],
        subject: testCopy.subject,
        html: emailPage(testCopy.title,
          `<p>${escapeHtml(testCopy.greeting)}</p>` +
          `<p>${escapeHtml(testCopy.body)}</p>`, lang),
        text: testCopy.text,
      };
    } else if ((NOTICE_KINDS as string[]).includes(kind)) {
      if (!isAdmin) {
        return errorJson(req, 403, "forbidden", "Admin access required.");
      }
      if (!isUuid(body.user_id)) {
        return errorJson(req, 400, "invalid_user_id", "A valid user_id is required.");
      }
      const target = await loadProfile(svc, body.user_id);
      if (!target) return errorJson(req, 404, "user_not_found");
      email = accountNotice(kind as AccountNoticeKind, target, {
        role: target.role,
      });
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
      const attachment = parseAttachment(body);
      if (attachment === "invalid") {
        return errorJson(req, 400, "invalid_attachment",
          "The report attachment is not a valid PDF or is too large to email. Download it instead.");
      }
      email = {
        // Always the caller's OWN registered email — never client-supplied.
        to: [callerProfile.email],
        subject,
        html: htmlBody || emailPage("Your report", `<pre>${escapeHtml(textBody)}</pre>`),
        text: textBody || undefined,
        attachmentBase64: attachment?.base64,
        attachmentFilename: attachment?.filename,
        attachmentContentType: attachment?.contentType,
      };
    } else {
      return errorJson(req, 400, "unknown_kind",
        "kind must be admin_new_request, approval, rejection, blocked, activated, role_changed, modules_changed, status, test or report.");
    }

    const result = await sendEmail(email);
    for (const extra of extraEmails) {
      // Other language groups of the same notice; best-effort.
      await sendEmail(extra).catch(() => null);
    }
    if (!result.sent) {
      return json(req, {
        ok: false,
        error: result.error,
        message: result.error === "email_not_configured"
          ? EMAIL_NOT_CONFIGURED_MESSAGE
          : "The email could not be sent. Check the SMTP/Resend secrets " +
            "(host, port, user, app password and sender address).",
        // Sanitized provider error, admin test sends only -- other kinds
        // keep the generic message so nothing internal leaks to users.
        ...(kind === "test" && result.detail
          ? { detail: result.detail }
          : {}),
      }, result.error === "email_not_configured" ? 200 : 502);
    }

    await writeAudit(svc, caller.id, `email_${kind}`, {
      recipients: email.to.length +
        extraEmails.reduce((n, e) => n + e.to.length, 0),
      subject: email.subject,
      attachment: email.attachmentFilename ?? null,
    });
    return json(req, {
      ok: true,
      kind,
      recipients: email.to.length +
        extraEmails.reduce((n, e) => n + e.to.length, 0),
      ...(kind === "test" ? { sent_to: callerProfile.email } : {}),
    });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
