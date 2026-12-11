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

// Same colours as the website: dark ink, gold accent, purple only for the button.
const INK = "#1B1924", INK2 = "#2A2340", SUN = "#F4B740", PURPLE = "#7A5CD1", MUTED = "#65636F", LINE = "#E6E5EB", PAGE = "#F6F6F8", TINT = "#EFEEF3";
const FONT = "'Plus Jakarta Sans','Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'SFMono-Regular',Menlo,Consolas,'Courier New',monospace";

export function siteUrl(req?: Request): string {
  const o = req?.headers.get("Origin");
  return (o && /^https:\/\//.test(o) ? o : Deno.env.get("SITE_URL") || "https://tsc-academy.pages.dev").replace(/\/$/, "");
}

// Course photos used on the website (Unsplash), for the top of emails.
const PHOTOS: Record<string, string> = {
  da: "1573164713712-03790a178651", dv: "1573496528298-f0e9d3c7ce55", ds: "1675250719891-37d4747c9e3d",
  ml: "1620829813573-7c9e1877706f", de: "1549086802-bb458f399f05", aml: "1614508569207-3295ac89d75f",
  air: "1573496005723-dcfdb52da3f0", dev: "1531498860502-7c67cf02f657", ux: "1634245482486-01004231a957",
  kids: "1653566031285-8e198bca09d5",
};
export function coursePhoto(courseId?: string | null): string {
  const id = (courseId && PHOTOS[courseId]) || "1531482615713-2afd69097998";
  return `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1160&h=420&q=70`;
}

export type Branded = {
  site: string;
  preheader: string;            // grey line inboxes show after the subject
  title: string;                // big heading in the email
  eyebrow?: string;             // small gold line above the heading, e.g. "Scholarship"
  image?: string;               // photo under the header
  greeting?: string;            // "Hello Mudathir,"
  paras: string[];              // body paragraphs (plain text)
  ticket?: { label: string; code: string; value: string; note?: string }; // coupon card
  details?: [string, string][]; // label/value rows
  button?: { label: string; url: string };
  steps?: string[];             // numbered "what to do" list
  after?: string[];             // paragraphs at the end
};

/** Wraps light text on a dark box so Gmail's dark mode does not turn it dark. Other mail apps ignore it. */
const keep = (html: string) => `<div class="gm-s"><div class="gm-d">${html}</div></div>`;

/** The academy's branded email, matching the website: dark header with gold accent, photo, white card. */
export function brandedHtml(b: Branded): string {
  const p = (t: string, extra = "") => `<p style="margin:0 0 16px;font:400 15px/1.65 ${FONT};color:${INK};${extra}">${linkify(esc(t)).replace(/\n/g, "<br>")}</p>`;
  const image = b.image
    ? `<tr><td style="padding:0;line-height:0;font-size:0"><img src="${esc(b.image)}" width="580" alt="" style="display:block;width:100%;max-width:580px;height:auto;border:0"></td></tr>`
    : "";
  const ticket = b.ticket
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 22px;border-collapse:separate"><tr><td bgcolor="${INK}" style="background:${INK};background-image:linear-gradient(135deg,${INK},${INK2});border-radius:16px;padding:22px 24px">
  <div style="font:700 11px/1.4 ${FONT};color:${SUN};letter-spacing:.14em;text-transform:uppercase">${esc(b.ticket.label)}</div>
  <div style="margin:10px 0 12px;padding:12px 16px;border:2px dashed #B98A33;border-radius:12px;text-align:center">${keep(`<div style="font:800 26px/1.2 ${MONO};color:#ffffff;letter-spacing:.12em">${esc(b.ticket.code)}</div>`)}</div>
  ${keep(`<div style="font:800 18px/1.4 ${FONT};color:#ffffff">${esc(b.ticket.value)}</div>${b.ticket.note ? `<div style="margin-top:4px;font:400 13px/1.5 ${FONT};color:#C9C6D3">${esc(b.ticket.note)}</div>` : ""}`)}
</td></tr></table>`
    : "";
  const details = b.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate">` +
      b.details.map(([k, v], i) => `<tr><td style="padding:12px 16px;${i ? `border-top:1px solid ${LINE};` : ""}font:600 13px/1.5 ${FONT};color:${MUTED};width:34%;vertical-align:top">${esc(k)}</td><td style="padding:12px 16px;${i ? `border-top:1px solid ${LINE};` : ""}font:700 14px/1.5 ${FONT};color:${INK};vertical-align:top;word-break:break-word;overflow-wrap:anywhere">${esc(v)}</td></tr>`).join("") +
      `</table>`
    : "";
  const button = b.button
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td align="center" bgcolor="${PURPLE}" style="border-radius:999px;background:${PURPLE}"><a href="${esc(b.button.url)}" style="display:block;padding:15px 26px;font:700 16px ${FONT};color:#ffffff;text-decoration:none;border-radius:999px;text-align:center">${keep(`<span style="color:#ffffff">${esc(b.button.label)} &rarr;</span>`)}</a></td></tr></table>`
    : "";
  const steps = b.steps?.length
    ? `<div style="font:700 11px/1.4 ${FONT};color:${MUTED};letter-spacing:.14em;text-transform:uppercase;margin:0 0 10px">What to do</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px">` +
      b.steps.map((t, i) => `<tr><td width="34" style="vertical-align:top;padding:0 0 12px"><div style="width:26px;height:26px;border-radius:50%;background:${TINT};font:800 13px/26px ${FONT};color:${INK};text-align:center">${i + 1}</div></td><td style="vertical-align:top;padding:2px 0 12px;font:400 14.5px/1.6 ${FONT};color:${INK}">${linkify(esc(t))}</td></tr>`).join("") +
      `</table>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(b.title)}</title>
<style>u + .body .gm-s{background:#000;mix-blend-mode:screen}u + .body .gm-d{background:#000;mix-blend-mode:difference}</style></head>
<body class="body" style="margin:0;padding:0;background:${PAGE}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(b.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${PAGE}" style="background:${PAGE}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid ${LINE}">
<tr><td bgcolor="${INK}" style="background:${INK};background-image:linear-gradient(135deg,${INK},${INK2});padding:22px 28px 26px">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td style="vertical-align:middle"><img src="${b.site}/email/logo-white.png" width="36" height="36" alt="" style="display:block;border:0;border-radius:9px"></td>
    <td style="vertical-align:middle;padding-left:11px">${keep(`<div style="font:800 16px/1.1 ${FONT};color:#ffffff">The Software Chasers</div><div style="font:600 11px/1.5 ${FONT};color:#A7A4B3;letter-spacing:.12em;text-transform:uppercase">Academy</div>`)}</td>
  </tr></table>
  <div style="height:22px;line-height:22px">&nbsp;</div>
  ${keep(`${b.eyebrow ? `<div style="font:700 12px/1.4 ${FONT};color:${SUN};letter-spacing:.14em;text-transform:uppercase;margin:0 0 8px">${esc(b.eyebrow)}</div>` : ""}<h1 style="margin:0;font:800 26px/1.25 ${FONT};color:#ffffff">${esc(b.title)}</h1>`)}
</td></tr>
${image}
<tr><td style="padding:28px 28px 8px">
  ${b.greeting ? p(b.greeting, "font-weight:600") : ""}${b.paras.map((x) => p(x)).join("")}${ticket}${details}${button}${steps}${(b.after ?? []).map((x) => p(x, `color:${MUTED};font-size:14px`)).join("")}
  <p style="margin:4px 0 24px;font:700 15px/1.6 ${FONT};color:${INK}">Mudathir M. Salahudeen<br><span style="font-weight:400;color:${MUTED};font-size:13.5px">Tutor, The Software Chasers Academy</span></p>
</td></tr>
<tr><td style="padding:18px 28px 22px;background:${PAGE};border-top:1px solid ${LINE}">
  <p style="margin:0;font:400 12px/1.7 ${FONT};color:${MUTED}">Live online classes in data, AI and software, taught from Kaduna, Nigeria.<br>
  <a href="${b.site}" style="color:${INK};text-decoration:none;font-weight:700">Website</a> &nbsp;&middot;&nbsp; <a href="${b.site}/#catalog" style="color:${INK};text-decoration:none;font-weight:700">Courses</a> &nbsp;&middot;&nbsp; Questions? Just reply to this email.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/** Plain-text twin of the branded email, for mail apps that do not show HTML. */
export function brandedText(b: Branded): string {
  const parts = [b.title, "", ...(b.greeting ? [b.greeting, ""] : []), ...b.paras.flatMap((x) => [x, ""])];
  if (b.ticket) parts.push(`${b.ticket.label}: ${b.ticket.code}`, b.ticket.value, ...(b.ticket.note ? [b.ticket.note] : []), "");
  if (b.details?.length) parts.push(...b.details.map(([k, v]) => `${k}: ${v}`), "");
  if (b.button) parts.push(`${b.button.label}: ${b.button.url}`, "");
  if (b.steps?.length) parts.push("What to do:", ...b.steps.map((t, i) => `${i + 1}. ${t}`), "");
  parts.push(...(b.after ?? []).flatMap((x) => [x, ""]), "Mudathir M. Salahudeen, Tutor", "", `The Software Chasers Academy · ${b.site}`);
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
  return `<div style="font:15px/1.55 ${FONT};color:${INK};max-width:560px"><p style="margin:0 0 16px;font-weight:800;color:${INK}">The Software Chasers</p>${paras}</div>`;
}
