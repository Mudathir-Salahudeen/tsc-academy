// Sends email through the academy's Gmail account (smtp.gmail.com, port 465).
// Set two secrets in Supabase under Edge Functions > Secrets:
//   GMAIL_USER          the Gmail address, e.g. thesoftwarechasers@gmail.com
//   GMAIL_APP_PASSWORD  a 16-character Google app password (not the normal password)
// Supabase blocks ports 25 and 587 from Edge Functions, so this uses 465.
// If the secrets are missing, nothing is sent and the caller carries on.
import nodemailer from "npm:nodemailer@6.9.16";

export type Mail = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export function mailReady(): boolean {
  return !!(Deno.env.get("GMAIL_USER") && Deno.env.get("GMAIL_APP_PASSWORD"));
}

export function adminAddress(): string | null {
  return Deno.env.get("ADMIN_EMAIL") || Deno.env.get("GMAIL_USER") || null;
}

export async function sendMail(m: Mail): Promise<boolean> {
  const user = Deno.env.get("GMAIL_USER"), pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) {
    console.warn("Email not sent: GMAIL_USER or GMAIL_APP_PASSWORD is not set");
    return false;
  }
  try {
    const transport = nodemailer.createTransport({
      host: "smtp.gmail.com", port: 465, secure: true,
      auth: { user, pass: pass.replace(/\s+/g, "") },
    });
    await transport.sendMail({
      from: `"The Software Chasers Academy" <${user}>`,
      to: m.to, subject: m.subject, text: m.text, html: m.html ?? textToHtml(m.text),
      replyTo: m.replyTo,
    });
    return true;
  } catch (e) {
    console.error("Email failed", (e as Error).message);
    return false;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
}

const PURPLE = "#7A5CD1", DARK = "#1E1A2E", MUTED = "#6C6785", TINT = "#F1ECFD", PAGE = "#F4F1FB";
const FONT = "'Plus Jakarta Sans','Segoe UI',Helvetica,Arial,sans-serif";

export function siteUrl(req?: Request): string {
  const o = req?.headers.get("Origin");
  return (o && /^https:\/\//.test(o) ? o : Deno.env.get("SITE_URL") || "https://tsc-academy.pages.dev").replace(/\/$/, "");
}

export type Branded = {
  site: string;
  preheader: string;          // grey line inboxes show after the subject
  title: string;              // big heading in the email
  greeting?: string;          // "Hello Mudathir,"
  paras: string[];            // body paragraphs (plain text)
  details?: [string, string][]; // label/value box, e.g. login details
  button?: { label: string; url: string };
  after?: string[];           // paragraphs under the button
};

/** The academy's branded email: purple header with the logo, white card, button, footer. */
export function brandedHtml(b: Branded): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font:400 15px/1.6 ${FONT};color:${DARK}">${linkify(esc(t)).replace(/\n/g, "<br>")}</p>`;
  const details = b.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${TINT};border-radius:12px;margin:4px 0 20px"><tr><td style="padding:16px 18px">` +
      b.details.map(([k, v]) => `<div style="font:600 12px/1.4 ${FONT};color:${MUTED};text-transform:uppercase;letter-spacing:.04em">${esc(k)}</div><div style="font:700 16px/1.5 ${FONT};color:${DARK};margin:0 0 10px;word-break:break-word;overflow-wrap:anywhere">${esc(v)}</div>`).join("") +
      `</td></tr></table>`
    : "";
  const button = b.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 22px"><tr><td style="border-radius:999px;background:${PURPLE}"><a href="${esc(b.button.url)}" style="display:inline-block;padding:13px 26px;font:700 15px ${FONT};color:#ffffff;text-decoration:none;border-radius:999px">${esc(b.button.label)}</a></td></tr></table>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(b.title)}</title></head>
<body style="margin:0;padding:0;background:${PAGE}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(b.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #E6E0F5">
<tr><td style="background:${PURPLE};background-image:linear-gradient(135deg,#8A6DDB,#5B3FC4);padding:22px 28px">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td style="vertical-align:middle"><img src="${b.site}/email/logo-white.png" width="40" height="40" alt="" style="display:block;border:0;border-radius:10px"></td>
    <td style="vertical-align:middle;padding-left:12px"><div style="font:800 19px/1.1 ${FONT};color:#ffffff">The Software Chasers</div><div style="font:600 12px/1.4 ${FONT};color:#E4DCFB;letter-spacing:.06em;text-transform:uppercase">Academy</div></td>
  </tr></table>
</td></tr>
<tr><td style="padding:30px 28px 10px">
  <h1 style="margin:0 0 18px;font:800 22px/1.3 ${FONT};color:${DARK}">${esc(b.title)}</h1>
  ${b.greeting ? p(b.greeting) : ""}${b.paras.map(p).join("")}${details}${button}${(b.after ?? []).map(p).join("")}
  <p style="margin:6px 0 24px;font:600 15px/1.6 ${FONT};color:${DARK}">The Software Chasers team</p>
</td></tr>
<tr><td style="padding:18px 28px 24px;border-top:1px solid #EEE9F8;background:#FBFAFE">
  <p style="margin:0 0 6px;font:600 13px/1.5 ${FONT};color:${DARK}">The Software Chasers Academy</p>
  <p style="margin:0;font:400 12px/1.6 ${FONT};color:${MUTED}">Live online classes in data, AI and software, taught from Kaduna, Nigeria.<br>
  <a href="${b.site}" style="color:${PURPLE};text-decoration:none;font-weight:600">Website</a> &nbsp;·&nbsp; <a href="${b.site}/#catalog" style="color:${PURPLE};text-decoration:none;font-weight:600">Courses</a> &nbsp;·&nbsp; Questions? Reply to this email.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/** Plain-text twin of the branded email, for mail apps that do not show HTML. */
export function brandedText(b: Branded): string {
  const parts = [b.title, "", ...(b.greeting ? [b.greeting, ""] : []), ...b.paras.flatMap((x) => [x, ""])];
  if (b.details?.length) parts.push(...b.details.map(([k, v]) => `${k}: ${v}`), "");
  if (b.button) parts.push(`${b.button.label}: ${b.button.url}`, "");
  parts.push(...(b.after ?? []).flatMap((x) => [x, ""]), "The Software Chasers team", "", `The Software Chasers Academy · ${b.site}`);
  return parts.join("\n");
}

export function sendBranded(to: string, subject: string, b: Branded, replyTo?: string): Promise<boolean> {
  return sendMail({ to, subject, text: brandedText(b), html: brandedHtml(b), replyTo });
}

function linkify(s: string): string {
  return s.replace(/(https?:\/\/[^\s<]+)/g, `<a href="$1" style="color:${PURPLE};font-weight:600">$1</a>`);
}

/** Simple layout for internal notes to staff. */
export function textToHtml(text: string): string {
  const paras = text.trim().split(/\n{2,}/).map((x) => `<p style="margin:0 0 14px">${linkify(esc(x)).replace(/\n/g, "<br>")}</p>`).join("");
  return `<div style="font:15px/1.55 ${FONT};color:${DARK};max-width:560px"><p style="margin:0 0 16px;font-weight:800;color:${PURPLE}">The Software Chasers</p>${paras}</div>`;
}
