// Emails a coupon to up to 20 people, in the academy's branded layout.
// Only the super admin, or an admin of the coupon's course, may send it.
// Each email has a button that opens the enroll page with the course chosen and the code filled in.
import { adminClient, callerFrom } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { coursePhoto, mailReady, sendBranded, siteUrl } from "../_shared/mail.ts";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const naira = (n: number) => "₦" + Math.round(n).toLocaleString("en-NG");
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);

  try {
    const admin = adminClient();
    const caller = await callerFrom(req, admin);
    if (!caller) return json(req, { error: "Please log in again, then try once more." }, 401);
    if (!mailReady()) return json(req, { error: "Email is not set up yet (GMAIL_USER and GMAIL_APP_PASSWORD in Supabase)." }, 500);

    const body = await req.json().catch(() => ({}));
    const code = String(body?.code ?? "").trim().toUpperCase();
    const message = String(body?.message ?? "").trim().slice(0, 600);
    const raw: string[] = Array.isArray(body?.emails) ? body.emails : String(body?.emails ?? "").split(/[\s,;]+/);
    const emails = [...new Set(raw.map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
    if (!emails.length) return json(req, { error: "Add at least one email address." }, 400);
    if (emails.length > 20) return json(req, { error: "Send to 20 people or fewer at a time." }, 400);
    const badOnes = emails.filter((e) => !EMAIL_RE.test(e) || e.length > 254);
    if (badOnes.length) return json(req, { error: `Check this email address: ${badOnes[0]}` }, 400);

    const { data: c } = await admin.from("coupons")
      .select("code, course_id, percent_off, expires_at, max_uses, is_active").eq("code", code).maybeSingle();
    if (!c) return json(req, { error: "That coupon does not exist." }, 404);

    const { data: me } = await admin.from("profiles").select("role, full_name").eq("id", caller.id).maybeSingle();
    let allowed = me?.role === "super_admin";
    if (!allowed && me?.role === "admin" && c.course_id) {
      const { data: link } = await admin.from("course_staff").select("course_id").eq("user_id", caller.id).eq("course_id", c.course_id).maybeSingle();
      allowed = !!link;
    }
    if (!allowed) return json(req, { error: "Only the super admin or an admin of this course can send this coupon." }, 403);
    if (!c.is_active) return json(req, { error: "This coupon is turned off. Turn it on first." }, 400);
    if (new Date(c.expires_at).getTime() < Date.now()) return json(req, { error: "This coupon has expired." }, 400);

    const { data: course } = c.course_id
      ? await admin.from("courses").select("id, name, fee_naira, schedule, length_label, months").eq("id", c.course_id).maybeSingle()
      : { data: null };
    const { data: cohort } = await admin.from("cohorts").select("name").eq("is_open", true)
      .order("starts_on", { ascending: true, nullsFirst: false }).limit(1).maybeSingle();

    const site = siteUrl(req);
    const free = c.percent_off === 100;
    const courseName = course?.name ?? "any of our courses";
    const link = `${site}/?coupon=${encodeURIComponent(code)}${course ? `&course=${encodeURIComponent(course.id)}` : ""}#enrol`;

    const results: { email: string; sent: boolean }[] = [];
    for (const email of emails) {
      const { data: prof } = await admin.from("profiles").select("id, full_name").eq("email", email).maybeSingle();
      let confirmed = true;
      if (prof) {
        const { data: u } = await admin.auth.admin.getUserById(prof.id);
        confirmed = !!u?.user?.email_confirmed_at;
      }
      const first = (prof?.full_name || "").trim().split(/\s+/)[0];
      const steps = !prof
        ? ["Press the button above.", `Create your student account with this email address (${email}).`, free ? "Your coupon is already filled in. Press \"Enroll free\" and your class opens." : "Your coupon is already filled in. Pay the rest and your class opens."]
        : confirmed
          ? ["Press the button above.", `Log in with this email address (${email}). Forgot your password? Use \"Forgot your password?\" on the login page.`, free ? "Your coupon is already filled in. Press \"Enroll free\" and your class opens." : "Your coupon is already filled in. Pay the rest and your class opens."]
          : ["Press the button above and log in with this email address (" + email + ").", "You never confirmed this email. When the site asks, press \"Send me a new confirmation link\", open that email, then log in again.", free ? "Your coupon is already filled in. Press \"Enroll free\" and your class opens." : "Your coupon is already filled in. Pay the rest and your class opens."];
      const fee = course ? naira(course.fee_naira) : "";
      const pay = course ? naira(course.fee_naira - Math.round(course.fee_naira * c.percent_off / 100)) : "";

      const sent = await sendBranded(email, free ? `Your free place on ${courseName}` : `${c.percent_off}% off ${courseName} at The Software Chasers`, {
        site,
        preheader: free ? `Use code ${code} by ${day(c.expires_at)} to join for free.` : `Use code ${code} by ${day(c.expires_at)}.`,
        eyebrow: free ? "A free place for you" : `${c.percent_off}% off for you`,
        title: free ? `Join ${courseName}, on us` : `Join ${courseName} for less`,
        image: coursePhoto(course?.id),
        greeting: `Hello${first ? " " + first : ""},`,
        paras: [
          free
            ? `I am giving you a free place on ${courseName}, our live online class where you learn with a tutor beside you.`
            : `I am giving you ${c.percent_off}% off ${courseName}, our live online class where you learn with a tutor beside you.`,
          ...(message ? [message] : []),
        ],
        ticket: {
          label: "Your coupon code",
          code,
          value: free ? (course ? `Free. Covers the full ${fee} fee.` : "Free. Covers the full course fee.") : (course ? `${c.percent_off}% off. You pay ${pay} instead of ${fee}.` : `${c.percent_off}% off the course fee.`),
          note: `Use it by ${day(c.expires_at)}.${c.max_uses ? " Limited places." : ""}`,
        },
        details: [
          ["Course", course?.name ?? "Any open course"],
          ...(cohort?.name ? [["Class", `${cohort.name} cohort`] as [string, string]] : []),
          ...(course?.schedule ? [["When", course.schedule] as [string, string]] : []),
          ["Where", "Live online"],
        ],
        button: { label: free ? "Claim my free place" : "Enroll with my coupon", url: link },
        steps,
        after: [c.max_uses ? "This code is for you, so please do not share it." : "Please use it before it expires.", "Any questions? Just reply to this email."],
      }, Deno.env.get("ADMIN_EMAIL") || undefined);
      results.push({ email, sent });
      await admin.from("coupon_invites").insert({ code, email, sent, sent_by: caller.id });
    }

    const ok = results.filter((r) => r.sent).length;
    return json(req, { sent: ok, failed: results.length - ok, results });
  } catch (e) {
    console.error("send-coupon", e);
    return json(req, { error: "We could not send the emails. Please try again in a moment." }, 500);
  }
});
