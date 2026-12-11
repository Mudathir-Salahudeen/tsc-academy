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
      from: `"The Software Chasers" <${user}>`,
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

/** A plain, readable email body: paragraphs, with links made clickable. */
export function textToHtml(text: string): string {
  const paras = text.trim().split(/\n{2,}/).map((p) =>
    "<p style=\"margin:0 0 14px\">" +
    esc(p).replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#5B3FC4">$1</a>') +
    "</p>"
  ).join("");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1d1b26;max-width:560px">
<p style="margin:0 0 18px;font-weight:bold;color:#5B3FC4;font-size:17px">The Software Chasers</p>${paras}</div>`;
}
