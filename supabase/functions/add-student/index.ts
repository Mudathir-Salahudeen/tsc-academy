// Lets the super admin, or an admin of the course, add a student who paid outside the website.
// It creates the student's account if needed (with a temporary password the admin shares),
// records the payment as an offline payment, and enrolls the student in the open class.
import { adminClient, callerFrom } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { coursePhoto, sendBranded, siteUrl } from "../_shared/mail.ts";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function tempPassword(): string {
  // 10 characters without look-alikes (no 0/O, 1/l/I), easy to read out on the phone.
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);

  try {
    const admin = adminClient();
    const caller = await callerFrom(req, admin);
    if (!caller) return json(req, { error: "Please log in again, then try once more." }, 401);

    const body = await req.json().catch(() => ({}));
    const email = String(body?.email ?? "").trim().toLowerCase();
    const fullName = String(body?.full_name ?? "").trim().replace(/\s+/g, " ");
    const phone = String(body?.phone ?? "").trim();
    const courseId = String(body?.course_id ?? "").trim();
    const paid = Math.round(Number(body?.amount_naira ?? 0));
    if (!EMAIL_RE.test(email)) return json(req, { error: "Enter a valid email address." }, 400);
    if (fullName.split(" ").length < 2) return json(req, { error: "Enter the student's first and last name." }, 400);
    if (!Number.isFinite(paid) || paid < 0 || paid > 10_000_000) return json(req, { error: "Check the amount paid." }, 400);

    // Only the super admin or an admin of this course may add students to it.
    const { data: me } = await admin.from("profiles").select("role").eq("id", caller.id).maybeSingle();
    let allowed = me?.role === "super_admin";
    if (!allowed && me?.role === "admin") {
      const { data: link } = await admin.from("course_staff").select("course_id").eq("user_id", caller.id).eq("course_id", courseId).maybeSingle();
      allowed = !!link;
    }
    if (!allowed) return json(req, { error: "Only the super admin or an admin of this course can add students." }, 403);

    const { data: course } = await admin.from("courses").select("id, name").eq("id", courseId).maybeSingle();
    if (!course) return json(req, { error: "Choose a course." }, 400);
    const { data: cohort } = await admin.from("cohorts").select("id, name").eq("is_open", true)
      .order("starts_on", { ascending: true, nullsFirst: false }).limit(1).maybeSingle();
    if (!cohort) return json(req, { error: "There is no open class to add the student to." }, 400);

    // Find or create the account.
    let created = false, password: string | null = null;
    let { data: profile } = await admin.from("profiles").select("id, email, full_name, phone").eq("email", email).maybeSingle();
    if (!profile) {
      password = tempPassword();
      const { data: made, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { full_name: fullName, phone, learner_type: "Student" },
      });
      if (error || !made?.user) {
        const msg = /already/i.test(error?.message ?? "") ? "That email already has an account. Try again in a minute." : (error?.message ?? "Could not create the account.");
        return json(req, { error: msg }, 400);
      }
      created = true;
      profile = { id: made.user.id, email, full_name: fullName, phone };
    } else if (!profile.phone && phone) {
      await admin.from("profiles").update({ phone }).eq("id", profile.id);
    }

    const { data: already } = await admin.from("enrollments").select("id, status").eq("user_id", profile.id)
      .eq("course_id", course.id).eq("cohort_id", cohort.id).maybeSingle();
    if (already?.status === "active") {
      return json(req, { error: `${profile.full_name || email} is already on ${course.name}.`, enrolled: true }, 409);
    }

    let reference: string | null = null;
    if (paid > 0) {
      reference = `TSC-${course.id.toUpperCase()}-OFF-${Date.now().toString(36).toUpperCase()}`;
      const { error } = await admin.from("payments").insert({
        reference, user_id: profile.id, email, course_id: course.id, cohort_id: cohort.id,
        amount_kobo: paid * 100, status: "paid", channel: "offline", paid_at: new Date().toISOString(),
        note: `Paid outside the website. Added by ${caller.email ?? "staff"}.`,
      });
      if (error) throw new Error(error.message);
    }
    if (already) {
      await admin.from("enrollments").update({ status: "active", payment_reference: reference }).eq("id", already.id);
    } else {
      const { error } = await admin.from("enrollments").insert({ user_id: profile.id, course_id: course.id, cohort_id: cohort.id, payment_reference: reference });
      if (error) throw new Error(error.message);
    }

    // Email the student their login details (or a note that the course is now on their account).
    const site = siteUrl(req);
    const name = profile.full_name || fullName, first = name.split(" ")[0];
    const emailed = await sendBranded(email, `Your place on ${course.name} at The Software Chasers`, created
      ? {
        site,
        preheader: `Your student account is ready. Here are your login details for ${course.name}.`,
        eyebrow: "Your place is ready",
        title: `Welcome to ${course.name}`,
        image: coursePhoto(course.id),
        greeting: `Hello ${first},`,
        paras: [`You have a place on ${course.name} (${cohort.name} class). Your student account is ready. Here are your login details:`],
        details: [["Email", email], ["Temporary password", password ?? ""]],
        button: { label: "Log in to your classes", url: `${site}/#login` },
        after: [
          "After you log in, change your password under My account.",
          "Your sessions, slides and data files are under My courses. Each session opens on its class day, and the answers open the day after.",
        ],
      }
      : {
        site,
        preheader: `${course.name} is now open on your account.`,
        eyebrow: "New course on your account",
        title: `You now have access to ${course.name}`,
        image: coursePhoto(course.id),
        greeting: `Hello ${first},`,
        paras: [
          `${course.name} (${cohort.name} class) is now on your account.`,
          "Log in with your usual email and password. Your sessions, slides and data files are under My courses. Each session opens on its class day.",
        ],
        button: { label: "Go to my classes", url: `${site}/#login` },
        after: ["Forgot your password? Use \"Forgot password\" on the login page."],
      });

    return json(req, { created, password, email, full_name: name, course: course.name, cohort: cohort.name, emailed });
  } catch (e) {
    console.error("add-student failed", e);
    return json(req, { error: "Could not add the student. Please try again." }, 500);
  }
});
