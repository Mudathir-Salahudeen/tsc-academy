// Adds someone to a course waitlist and emails them a confirmation.
// The academy's own inbox also gets a short note about the new name.
import { adminClient } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { adminAddress, coursePhoto, sendBranded, sendMail, siteUrl } from "../_shared/mail.ts";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const courseId = String(body?.course_id ?? "").trim();
    const fullName = String(body?.full_name ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    const email = String(body?.email ?? "").trim().toLowerCase();
    const phone = String(body?.phone ?? "").trim().slice(0, 30);
    const note = String(body?.note ?? "").trim().slice(0, 1000) || null;
    if (fullName.split(" ").length < 2) return json(req, { error: "Enter your first and last name." }, 400);
    if (!EMAIL_RE.test(email) || email.length > 200) return json(req, { error: "Enter a valid email address." }, 400);
    if (phone.replace(/\D/g, "").length < 10) return json(req, { error: "Enter a phone number with at least 10 digits." }, 400);

    const admin = adminClient();
    const { data: course } = await admin.from("courses").select("id, name, is_active").eq("id", courseId).maybeSingle();
    if (!course || !course.is_active) return json(req, { error: "That course was not found." }, 400);

    const { error } = await admin.from("waitlist").insert({ course_id: course.id, full_name: fullName, email, phone, note });
    if (error) {
      if (error.code === "23505") return json(req, { ok: true, already: true });
      throw new Error(error.message);
    }

    const site = siteUrl(req);
    const first = fullName.split(" ")[0];
    const sent = await sendBranded(email, `You are on the waitlist for ${course.name}`, {
      site,
      preheader: `We will email you as soon as ${course.name} opens. There is nothing to pay now.`,
      eyebrow: course.name,
      title: "You are on the waitlist",
      image: coursePhoto(course.id),
      greeting: `Hello ${first},`,
      paras: [
        `Thank you for joining the waitlist for ${course.name}.`,
        "We will email you here as soon as the course opens, with the start date and fee. There is nothing to pay now.",
      ],
      details: [["Course", course.name], ["Phone we have for you", phone]],
      button: { label: "See all our courses", url: `${site}/#catalog` },
      after: ["Have a question? Just reply to this email."],
    });
    const to = adminAddress();
    if (to) {
      await sendMail({
        to, replyTo: email,
        subject: `New waitlist: ${fullName} for ${course.name}`,
        text: `${fullName} joined the waitlist for ${course.name}.\n\nEmail: ${email}\nPhone: ${phone}${note ? `\nNote: ${note}` : ""}\n\nSee everyone waiting at ${site}/#teach-waitlist`,
      });
    }
    return json(req, { ok: true, emailed: sent });
  } catch (e) {
    console.error("join-waitlist failed", e);
    return json(req, { error: "We could not save your details. Please try again." }, 500);
  }
});
