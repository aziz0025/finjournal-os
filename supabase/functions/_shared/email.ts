// Shared email sender for FinJournal OS Edge Functions (v12.4.0).
//
// Used by send-email (test/report/notices) and admin-actions (account
// decision notices are sent by the action itself, matching Ubuntu, so the
// frontend no longer has to fire a second call that could be forgotten).
//
// Secrets (Dashboard -> Edge Functions -> Secrets; never in code):
//   Preferred SMTP (e.g. the dedicated Gmail sender, app password):
//     SMTP_HOST=smtp.gmail.com  SMTP_PORT=465  SMTP_USER=<sender email>
//     SMTP_PASS=<app password>  SMTP_FROM="FinJournal OS <sender email>"
//   Supabase Edge Functions block outbound ports 25 and 587, so use 465
//   (implicit TLS). denomailer: tls:true = implicit TLS (465),
//   tls:false = STARTTLS (587) -- the mode is derived from the port below,
//   so a stale SMTP_TLS secret cannot pair the wrong mode with the port.
//   Or Resend: RESEND_API_KEY + EMAIL_FROM.
// Note: Supabase Auth's own SMTP/templates send the 6-digit codes; this
// module only sends app notifications and report emails. Recipients are
// always resolved by the caller from the profiles table, never trusted
// from the request body.

import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { mimePart, mimeSubject } from "./mime.ts";

/** Trimmed env value (Dashboard secrets often pick up stray spaces). */
function env(name: string): string {
  return (Deno.env.get(name) ?? "").trim();
}

/** App passwords are shown grouped ("abcd efgh ..."); strip all spaces. */
function smtpPassword(): string {
  return (env("SMTP_PASS") || env("SMTP_PASSWORD")).replace(/\s+/g, "");
}

/**
 * Sanitized "Name: message" for logs / admin test detail. Redacts every
 * configured secret value (and the space-grouped password form), strips
 * control characters and caps length -- never leaks credentials.
 */
export function sanitizedErrorDetail(err: unknown): string {
  const name = err instanceof Error && err.name ? err.name : "Error";
  let message = err instanceof Error ? err.message : String(err ?? "");
  const secrets = [
    env("SMTP_PASS"), env("SMTP_PASSWORD"), smtpPassword(),
    env("RESEND_API_KEY"),
  ].filter((v) => v.length >= 4);
  for (const secret of secrets) {
    message = message.split(secret).join("[redacted]");
    const grouped = secret.replace(/\s+/g, "");
    if (grouped !== secret) message = message.split(grouped).join("[redacted]");
  }
  message = message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 300);
  return message ? `${name}: ${message}` : name;
}

export interface OutgoingEmail {
  to: string[];
  subject: string;
  html: string;
  text?: string;
  attachmentBase64?: string;
  attachmentFilename?: string;
  attachmentContentType?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export type UiLanguage = "en" | "de" | "fa";
export function uiLanguage(value: unknown): UiLanguage {
  const code = String(value || "").trim().toLowerCase().slice(0, 2);
  return code === "de" || code === "fa" ? code : "en";
}

export function emailPage(
  title: string,
  bodyHtml: string,
  language: UiLanguage = "en",
): string {
  const dir = language === "fa" ? "rtl" : "ltr";
  return `<!doctype html><html lang="${language}" dir="${dir}"><body style="font-family:Arial,Helvetica,sans-serif;background:#0b1220;padding:24px">
  <div style="max-width:560px;margin:0 auto;background:#111a2e;border:1px solid #1e2a44;border-radius:8px;padding:28px;color:#e6edf7">
    <h1 style="font-size:20px;margin:0 0 16px;color:#2dd4bf">FinJournal OS</h1>
    <h2 style="font-size:16px;margin:0 0 12px">${escapeHtml(title)}</h2>
    <div style="font-size:14px;line-height:1.6">${bodyHtml}</div>
  </div></body></html>`;
}

export function smtpConfigured(): boolean {
  return Boolean(env("SMTP_HOST") && env("SMTP_USER") && smtpPassword());
}

export function emailConfigured(): boolean {
  return smtpConfigured() || Boolean(env("RESEND_API_KEY"));
}

/** Split "Name <a@b.c>" / "a@b.c" into sender name + address. */
function parseFrom(value: string): { name: string | null; address: string | null } {
  const match = value.match(/^(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/);
  if (match) {
    return { name: match[1].replace(/^"|"$/g, "").trim() || null, address: match[2] };
  }
  return { name: null, address: value.includes("@") ? value : null };
}

/**
 * Non-secret email configuration summary for the admin status card.
 * Reports only whether secrets are SET (booleans) plus the public
 * routing facts (provider, from address, host, port) -- never the
 * password, API key or SMTP username.
 */
export function emailStatus(): {
  configured: boolean;
  provider: "smtp" | "resend" | null;
  from_address: string | null;
  sender_name: string | null;
  host: string | null;
  port: number | null;
  tls: boolean | null;
  password_set: boolean;
  api_key_set: boolean;
  missing: string[];
} {
  const smtp = smtpConfigured();
  const resend = Boolean(env("RESEND_API_KEY"));
  const provider = smtp ? "smtp" : resend ? "resend" : null;
  const fromRaw = smtp
    ? (env("SMTP_FROM") || env("EMAIL_FROM") || env("SMTP_USER"))
    : resend
    ? (env("EMAIL_FROM") || "FinJournal OS <onboarding@resend.dev>")
    : (env("SMTP_FROM") || env("EMAIL_FROM"));
  const from = parseFrom(fromRaw);
  const port = smtp ? (Number(env("SMTP_PORT")) || 465) : null;
  const missing: string[] = [];
  if (!provider) {
    if (!env("SMTP_HOST")) missing.push("SMTP_HOST");
    if (!env("SMTP_USER")) missing.push("SMTP_USER");
    if (!smtpPassword()) missing.push("SMTP_PASS");
    missing.push("or RESEND_API_KEY + EMAIL_FROM");
  }
  return {
    configured: Boolean(provider),
    provider,
    from_address: from.address,
    sender_name: from.name,
    host: smtp ? env("SMTP_HOST") : null,
    port,
    // Same derivation as sendViaSmtp: 465 implicit TLS, 587/25 STARTTLS.
    tls: port === null ? null
      : port === 465 ? true
      : (port === 587 || port === 25) ? false
      : env("SMTP_TLS").toLowerCase() === "true",
    password_set: Boolean(smtpPassword()),
    api_key_set: resend,
    missing,
  };
}

export const EMAIL_NOT_CONFIGURED_MESSAGE =
  "Email is not set up yet. Ask the admin to set the Edge Function " +
  "secrets SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM " +
  "(or RESEND_API_KEY and EMAIL_FROM) in the Supabase Dashboard.";

async function sendViaResend(email: OutgoingEmail): Promise<boolean> {
  const apiKey = env("RESEND_API_KEY");
  const from = env("EMAIL_FROM") ||
    "FinJournal OS <onboarding@resend.dev>";
  const payload: Record<string, unknown> = {
    from,
    to: email.to,
    subject: email.subject,
    html: email.html,
  };
  if (email.text) payload.text = email.text;
  if (email.attachmentBase64 && email.attachmentFilename) {
    payload.attachments = [{
      filename: email.attachmentFilename,
      content: email.attachmentBase64,
      ...(email.attachmentContentType
        ? { content_type: email.attachmentContentType }
        : {}),
    }];
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await Promise.resolve(res.text()).catch(() => "");
  if (!res.ok) {
    // Sanitized upstream (secret redacted) before log / admin test detail.
    throw new Error(`Resend HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return true;
}

async function sendViaSmtp(email: OutgoingEmail): Promise<boolean> {
  // Default 465: Supabase blocks outbound 25/587 from Edge Functions.
  const port = Number(env("SMTP_PORT")) || 465;
  const from = env("SMTP_FROM") || env("EMAIL_FROM") ||
    `FinJournal OS <${env("SMTP_USER")}>`;
  // denomailer tls:true = implicit TLS (465); tls:false = STARTTLS (587).
  // Derive from the well-known ports so SMTP_TLS=true + 587 (the old
  // default pairing) can no longer attempt implicit TLS on a STARTTLS port.
  const tls = port === 465
    ? true
    : (port === 587 || port === 25)
    ? false
    : env("SMTP_TLS").toLowerCase() === "true";
  const client = new SMTPClient({
    connection: {
      hostname: env("SMTP_HOST"),
      port,
      tls,
      auth: {
        username: env("SMTP_USER"),
        password: smtpPassword(),
      },
    },
    client: {
      warning: "log",
      // After denomailer's own (broken) encoding of the subject.
      preprocessors: [(mail) => ({ ...mail, subject: mimeSubject(email.subject) })],
    },
  });
  try {
    await client.send({
      from,
      to: email.to,
      subject: email.subject,
      mimeContent: [
        mimePart("text/plain", email.text ??
          "FinJournal OS notification (open the app for details)."),
        mimePart("text/html", email.html),
      ],
      attachments: email.attachmentBase64 && email.attachmentFilename
        ? [{
          filename: email.attachmentFilename,
          content: email.attachmentBase64,
          encoding: "base64" as const,
          contentType: email.attachmentContentType ?? "application/pdf",
        }]
        : undefined,
    });
    return true;
  } finally {
    // denomailer close() may return undefined (not a Promise) in some
    // versions -- calling .catch on it threw TypeError after a successful
    // send, turning success into send_failed. Never let cleanup fail.
    try {
      await Promise.resolve(client.close()).catch(() => {});
    } catch { /* ignore cleanup errors */ }
  }
}

export type EmailResult =
  | { sent: true }
  | {
    sent: false;
    error: "email_not_configured" | "send_failed";
    /** Sanitized provider error; only surfaced to admins on test sends. */
    detail?: string;
  };

/**
 * Send one email, best-effort: never throws. Callers report `sent` to the
 * frontend (Ubuntu returns email_sent) and continue either way -- a mail
 * failure must never roll back an account decision.
 */
export async function sendEmail(email: OutgoingEmail): Promise<EmailResult> {
  const recipients = email.to.filter(
    (e) => typeof e === "string" && e.includes("@"),
  );
  if (recipients.length === 0) {
    return { sent: false, error: "send_failed", detail: "No valid recipient address." };
  }
  if (!emailConfigured()) {
    return { sent: false, error: "email_not_configured" };
  }
  const provider = smtpConfigured() ? "smtp" : "resend";
  try {
    const ok = provider === "smtp"
      ? await sendViaSmtp({ ...email, to: recipients })
      : await sendViaResend({ ...email, to: recipients });
    if (ok) return { sent: true };
    const detail = "Provider returned a non-success result.";
    console.error(`[email] send_failed provider=${provider} detail=${detail}`);
    return { sent: false, error: "send_failed", detail };
  } catch (err) {
    const detail = sanitizedErrorDetail(err);
    // Host/port only -- never user, password, from or recipient.
    const where = provider === "smtp"
      ? ` host=${env("SMTP_HOST")} port=${Number(env("SMTP_PORT")) || 465}`
      : "";
    console.error(`[email] send_failed provider=${provider}${where} detail=${detail}`);
    return { sent: false, error: "send_failed", detail };
  }
}

export type AccountNoticeKind =
  | "approval"
  | "rejection"
  | "blocked"
  | "activated"
  | "role_changed"
  | "modules_changed"
  | "account_deleted"
  | "ownership_received"
  | "ownership_transferred";

/** Human label + what the role can do, for role_changed notices. */
const ROLE_NOTICE_TEXT: Record<string, string> = {
  owner: "You are now the owner of FinJournal OS, with full control " +
    "including admin accounts. Account management only: you still " +
    "cannot see other users' financial data.",
  admin: "You are now an administrator of FinJournal OS. With that comes " +
    "account management only: you still cannot see other users' " +
    "financial data.",
  manager: "You are now a manager of FinJournal OS. You can approve, " +
    "reject, block and activate support and user accounts and view " +
    "the audit log. You cannot see other users' financial data.",
  support: "You are now Support / Moderator of FinJournal OS. You can " +
    "view the user list and system status to help users, but you " +
    "cannot change any account or see financial data.",
  user: "Your FinJournal OS role is now a standard user account. " +
    "Your own data is unchanged.",
};


const ROLE_NOTICE_TEXT_DE: Record<string, string> = {
  owner: "Sie sind jetzt Eigentümer von FinJournal OS, mit voller " +
    "Kontrolle einschließlich der Admin-Konten. Nur Kontoverwaltung: " +
    "Sie können weiterhin keine Finanzdaten anderer Nutzer sehen.",
  admin: "Sie sind jetzt Administrator von FinJournal OS. Das bedeutet " +
    "nur Kontoverwaltung: Sie können weiterhin keine Finanzdaten " +
    "anderer Nutzer sehen.",
  manager: "Sie sind jetzt Manager von FinJournal OS. Sie können Support- " +
    "und Nutzerkonten genehmigen, ablehnen, blockieren und aktivieren " +
    "und das Audit-Protokoll einsehen. Sie können keine Finanzdaten " +
    "anderer Nutzer sehen.",
  support: "Sie sind jetzt Support / Moderator von FinJournal OS. Sie " +
    "können die Nutzerliste und den Systemstatus einsehen, um Nutzern " +
    "zu helfen, aber Sie können kein Konto ändern und keine " +
    "Finanzdaten sehen.",
  user: "Ihre FinJournal-OS-Rolle ist jetzt ein Standard-Nutzerkonto. " +
    "Ihre eigenen Daten sind unverändert.",
};
const ROLE_NOTICE_TEXT_FA: Record<string, string> = {
  owner: "شما اکنون مالک FinJournal OS هستید و کنترل کامل، از جمله " +
    "حساب‌های مدیر، را دارید. فقط مدیریت حساب: همچنان نمی‌توانید " +
    "داده‌های مالی کاربران دیگر را ببینید.",
  admin: "شما اکنون مدیر FinJournal OS هستید. این فقط مدیریت حساب است: " +
    "همچنان نمی‌توانید داده‌های مالی کاربران دیگر را ببینید.",
  manager: "شما اکنون مدیر میانی (Manager) در FinJournal OS هستید. " +
    "می‌توانید حساب‌های پشتیبانی و کاربران را تأیید، رد، مسدود و فعال " +
    "کنید و گزارش حسابرسی را ببینید. نمی‌توانید داده‌های مالی " +
    "کاربران دیگر را ببینید.",
  support: "شما اکنون پشتیبانی / ناظر FinJournal OS هستید. می‌توانید " +
    "فهرست کاربران و وضعیت سیستم را برای کمک به کاربران ببینید، اما " +
    "نمی‌توانید حسابی را تغییر دهید یا داده‌های مالی را ببینید.",
  user: "نقش شما در FinJournal OS اکنون یک حساب کاربری استاندارد است. " +
    "داده‌های خودتان بدون تغییر باقی می‌مانند.",
};

/** The account-decision notice Ubuntu emails the user (admin router). */
export function accountNotice(
  kind: AccountNoticeKind,
  target: { email: string; name?: string | null; language?: string | null },
  extra?: { role?: string },
): OutgoingEmail {
  const language = uiLanguage(target.language);
  const name = target.name?.trim() ? target.name.trim() : "there";
  const notices: Record<
    AccountNoticeKind,
    { subject: string; title: string; body: string }
  > = {
    approval: {
      subject: "Your FinJournal OS account has been approved",
      title: "Welcome to FinJournal OS",
      body: "Good news: your FinJournal OS account has been approved. " +
        "You can now sign in with your email address and password.",
    },
    rejection: {
      subject: "Your FinJournal OS account request",
      title: "Account request update",
      body: "Thank you for your interest in FinJournal OS. Unfortunately " +
        "your account request was not approved. Please contact the " +
        "administrator if you believe this is a mistake.",
    },
    blocked: {
      subject: "Your FinJournal OS account has been blocked",
      title: "Account blocked",
      body: "Your FinJournal OS account has been blocked by the " +
        "administrator and you can no longer sign in. Your data is kept. " +
        "Please contact the administrator if you believe this is a mistake.",
    },
    activated: {
      subject: "Your FinJournal OS account is active again",
      title: "Account activated",
      body: "Your FinJournal OS account is active again. " +
        "You can sign in as usual.",
    },
    role_changed: {
      subject: "Your FinJournal OS role was changed",
      title: "Role changed",
      body: ROLE_NOTICE_TEXT[extra?.role ?? "user"] ??
        ROLE_NOTICE_TEXT.user,
    },
    ownership_received: {
      subject: "You are now the owner of FinJournal OS",
      title: "Ownership transferred to you",
      body: "Ownership of FinJournal OS has been transferred to you. " +
        "You now have full control, including admin accounts and " +
        "transferring ownership. Account management only: you still " +
        "cannot see other users' financial data.",
    },
    ownership_transferred: {
      subject: "FinJournal OS ownership was transferred",
      title: "Ownership transferred",
      body: "You transferred ownership of FinJournal OS to another " +
        "account. Your account is now an administrator; your own " +
        "data is unchanged. If you did not do this, contact the " +
        "new owner immediately.",
    },
    modules_changed: {
      subject: "Your FinJournal OS module access was updated",
      title: "Module access updated",
      body: "The administrator updated which FinJournal OS modules are " +
        "available to your account. Sign in to see the change; your data " +
        "is unchanged.",
    },
    account_deleted: {
      subject: "Your FinJournal OS account was deleted",
      title: "Account deleted",
      body: "Your FinJournal OS account and its data have been deleted " +
        "by the administrator. Please contact the administrator if you " +
        "believe this is a mistake.",
    },
  };

  const noticesDe: Record<
    AccountNoticeKind,
    { subject: string; title: string; body: string }
  > = {
    approval: {
      subject: "Ihr FinJournal-OS-Konto wurde genehmigt",
      title: "Willkommen bei FinJournal OS",
      body: "Gute Nachrichten: Ihr FinJournal-OS-Konto wurde genehmigt. " +
        "Sie können sich jetzt mit Ihrer E-Mail-Adresse und Ihrem " +
        "Passwort anmelden.",
    },
    rejection: {
      subject: "Ihre FinJournal-OS-Kontoanfrage",
      title: "Aktualisierung Ihrer Kontoanfrage",
      body: "Vielen Dank für Ihr Interesse an FinJournal OS. Leider wurde " +
        "Ihre Kontoanfrage nicht genehmigt. Bitte kontaktieren Sie den " +
        "Administrator, wenn Sie glauben, dass dies ein Fehler ist.",
    },
    blocked: {
      subject: "Ihr FinJournal-OS-Konto wurde blockiert",
      title: "Konto blockiert",
      body: "Ihr FinJournal-OS-Konto wurde vom Administrator blockiert " +
        "und Sie können sich nicht mehr anmelden. Ihre Daten bleiben " +
        "erhalten. Bitte kontaktieren Sie den Administrator, wenn Sie " +
        "glauben, dass dies ein Fehler ist.",
    },
    activated: {
      subject: "Ihr FinJournal-OS-Konto ist wieder aktiv",
      title: "Konto aktiviert",
      body: "Ihr FinJournal-OS-Konto ist wieder aktiv. " +
        "Sie können sich wie gewohnt anmelden.",
    },
    role_changed: {
      subject: "Ihre FinJournal-OS-Rolle wurde geändert",
      title: "Rolle geändert",
      body: ROLE_NOTICE_TEXT_DE[extra?.role ?? "user"] ??
        ROLE_NOTICE_TEXT_DE.user,
    },
    ownership_received: {
      subject: "Sie sind jetzt Eigentümer von FinJournal OS",
      title: "Eigentum an Sie übertragen",
      body: "Das Eigentum an FinJournal OS wurde an Sie übertragen. Sie " +
        "haben jetzt die volle Kontrolle, einschließlich der " +
        "Admin-Konten und der Eigentumsübertragung. Nur " +
        "Kontoverwaltung: Sie können weiterhin keine Finanzdaten " +
        "anderer Nutzer sehen.",
    },
    ownership_transferred: {
      subject: "Das FinJournal-OS-Eigentum wurde übertragen",
      title: "Eigentum übertragen",
      body: "Sie haben das Eigentum an FinJournal OS an ein anderes " +
        "Konto übertragen. Ihr Konto ist jetzt ein Administratorkonto; " +
        "Ihre eigenen Daten sind unverändert. Wenn Sie dies nicht " +
        "getan haben, kontaktieren Sie sofort den neuen Eigentümer.",
    },
    modules_changed: {
      subject: "Ihr FinJournal-OS-Modulzugang wurde aktualisiert",
      title: "Modulzugang aktualisiert",
      body: "Der Administrator hat aktualisiert, welche " +
        "FinJournal-OS-Module für Ihr Konto verfügbar sind. Melden " +
        "Sie sich an, um die Änderung zu sehen; Ihre Daten sind " +
        "unverändert.",
    },
    account_deleted: {
      subject: "Ihr FinJournal-OS-Konto wurde gelöscht",
      title: "Konto gelöscht",
      body: "Ihr FinJournal-OS-Konto und seine Daten wurden vom " +
        "Administrator gelöscht. Bitte kontaktieren Sie den " +
        "Administrator, wenn Sie glauben, dass dies ein Fehler ist.",
    },
  };
  const noticesFa: Record<
    AccountNoticeKind,
    { subject: string; title: string; body: string }
  > = {
    approval: {
      subject: "حساب FinJournal OS شما تأیید شد",
      title: "به FinJournal OS خوش آمدید",
      body: "خبر خوب: حساب FinJournal OS شما تأیید شد. اکنون می‌توانید " +
        "با آدرس ایمیل و رمز عبور خود وارد شوید.",
    },
    rejection: {
      subject: "درخواست حساب FinJournal OS شما",
      title: "به‌روزرسانی درخواست حساب",
      body: "از علاقه شما به FinJournal OS سپاسگزاریم. متأسفانه درخواست " +
        "حساب شما تأیید نشد. اگر فکر می‌کنید اشتباهی رخ داده است، " +
        "لطفاً با مدیر تماس بگیرید.",
    },
    blocked: {
      subject: "حساب FinJournal OS شما مسدود شد",
      title: "حساب مسدود شد",
      body: "حساب FinJournal OS شما توسط مدیر مسدود شد و دیگر نمی‌توانید " +
        "وارد شوید. داده‌های شما حفظ می‌شوند. اگر فکر می‌کنید اشتباهی " +
        "رخ داده است، لطفاً با مدیر تماس بگیرید.",
    },
    activated: {
      subject: "حساب FinJournal OS شما دوباره فعال است",
      title: "حساب فعال شد",
      body: "حساب FinJournal OS شما دوباره فعال است. " +
        "می‌توانید مانند همیشه وارد شوید.",
    },
    role_changed: {
      subject: "نقش شما در FinJournal OS تغییر کرد",
      title: "نقش تغییر کرد",
      body: ROLE_NOTICE_TEXT_FA[extra?.role ?? "user"] ??
        ROLE_NOTICE_TEXT_FA.user,
    },
    ownership_received: {
      subject: "شما اکنون مالک FinJournal OS هستید",
      title: "مالکیت به شما منتقل شد",
      body: "مالکیت FinJournal OS به شما منتقل شد. اکنون کنترل کامل، از " +
        "جمله حساب‌های مدیر و انتقال مالکیت، را دارید. فقط مدیریت " +
        "حساب: همچنان نمی‌توانید داده‌های مالی کاربران دیگر را ببینید.",
    },
    ownership_transferred: {
      subject: "مالکیت FinJournal OS منتقل شد",
      title: "مالکیت منتقل شد",
      body: "شما مالکیت FinJournal OS را به حساب دیگری منتقل کردید. " +
        "حساب شما اکنون یک حساب مدیر است؛ داده‌های خودتان بدون تغییر " +
        "باقی می‌مانند. اگر شما این کار را نکرده‌اید، فوراً با مالک " +
        "جدید تماس بگیرید.",
    },
    modules_changed: {
      subject: "دسترسی ماژول‌های FinJournal OS شما به‌روز شد",
      title: "دسترسی ماژول‌ها به‌روز شد",
      body: "مدیر به‌روز کرد که کدام ماژول‌های FinJournal OS برای حساب " +
        "شما در دسترس هستند. برای دیدن تغییر وارد شوید؛ داده‌های شما " +
        "بدون تغییر باقی می‌مانند.",
    },
    account_deleted: {
      subject: "حساب FinJournal OS شما حذف شد",
      title: "حساب حذف شد",
      body: "حساب FinJournal OS و داده‌های آن توسط مدیر حذف شد. اگر فکر " +
        "می‌کنید اشتباهی رخ داده است، لطفاً با مدیر تماس بگیرید.",
    },
  };
  const notice = language === "de"
    ? noticesDe[kind]
    : language === "fa"
    ? noticesFa[kind]
    : notices[kind];
  const greeting = language === "de"
    ? `Hallo ${name},`
    : language === "fa"
    ? `سلام ${name}،`
    : `Hello ${name},`;
  return {
    to: [target.email],
    subject: notice.subject,
    html: emailPage(
      notice.title,
      `<p>${escapeHtml(greeting)}</p><p>${escapeHtml(notice.body)}</p>`,
      language,
    ),
    text: `${greeting}\n\n${notice.body}\n`,
  };
}
