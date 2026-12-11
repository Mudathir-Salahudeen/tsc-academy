// Starts a Paystack payment for one course.
// The browser sends the course id and, if any, a coupon code. The price comes from the database.
// With preview:true it only checks the coupon and returns the new total.
import { adminClient, callerFrom, paystackSecret } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { paystackRequest, type RpcClient, settle } from "../_shared/paystack.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    // The site asks this once to know whether to show the "test mode" note. Reveals nothing secret.
    if (body?.mode_check) return json(req, { test_mode: paystackSecret().startsWith("sk_test_") });

    const admin = adminClient();
    const user = await callerFrom(req, admin);
    if (!user?.email) return json(req, { error: "Please log in again, then try once more." }, 401);

    const courseId = String(body?.course_id ?? "").trim();
    if (!courseId) return json(req, { error: "Choose a course first." }, 400);

    const { data: course } = await admin
      .from("courses")
      .select("id, name, fee_naira, is_active, enroll_status")
      .eq("id", courseId)
      .maybeSingle();
    if (!course || !course.is_active) {
      return json(req, { error: "This course is not open for enrollment right now." }, 400);
    }
    if (course.enroll_status === "waitlist") {
      return json(req, { error: "This course is not open yet. Join the waitlist on the course page." }, 400);
    }

    const { data: cohort } = await admin
      .from("cohorts")
      .select("id, name")
      .eq("is_open", true)
      .order("starts_on", { ascending: true, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    if (!cohort) return json(req, { error: "Enrollment is closed for now. Please check back soon." }, 400);

    const { data: already } = await admin
      .from("enrollments")
      .select("id")
      .eq("user_id", user.id)
      .eq("course_id", course.id)
      .eq("cohort_id", cohort.id)
      .eq("status", "active")
      .maybeSingle();
    if (already) return json(req, { error: "You are already enrolled in this course.", enrolled: true }, 409);

    // Coupon check. Every rule is checked here on the server, never trusted from the browser.
    const code = String(body?.coupon ?? "").trim().toUpperCase();
    let percent = 0;
    if (code) {
      const bad = (msg: string) => json(req, { error: msg, coupon_error: true }, 400);
      if (!/^[A-Z0-9-]{4,30}$/.test(code)) return bad("That coupon code is not valid.");
      const { data: c } = await admin
        .from("coupons")
        .select("code, course_id, percent_off, expires_at, max_uses, is_active")
        .eq("code", code)
        .maybeSingle();
      if (!c || !c.is_active) return bad("That coupon code is not valid.");
      if (new Date(c.expires_at).getTime() < Date.now()) return bad("This coupon has expired.");
      if (c.course_id && c.course_id !== course.id) return bad("This coupon is for a different course.");
      const { data: mine } = await admin
        .from("coupon_redemptions").select("id").eq("code", code).eq("user_id", user.id).maybeSingle();
      if (mine) return bad("You have already used this coupon.");
      if (c.max_uses) {
        const { count } = await admin
          .from("coupon_redemptions").select("id", { count: "exact", head: true }).eq("code", code);
        if ((count ?? 0) >= c.max_uses) return bad("This coupon has been used up.");
      }
      percent = c.percent_off;
    }
    const fee = Number(course.fee_naira);
    const discountNaira = Math.round((fee * percent) / 100);
    const payNaira = fee - discountNaira;
    if (payNaira > 0 && payNaira < 100) {
      return json(req, { error: "This coupon leaves less than \u20a6100 to pay, which Paystack cannot take. Please contact the academy.", coupon_error: true }, 400);
    }
    if (body?.preview) {
      return json(req, { coupon: code || null, percent_off: percent, fee_naira: fee, discount_naira: discountNaira, pay_naira: payNaira });
    }

    // Before charging again, check this student's unfinished payments for the same course.
    // If one actually went through (for example the network dropped), enroll them instead.
    const since = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
    const { data: open } = await admin
      .from("payments")
      .select("reference")
      .eq("user_id", user.id)
      .eq("course_id", course.id)
      .eq("status", "pending")
      .gte("created_at", since);
    for (const p of open ?? []) {
      try {
        if ((await settle(admin as unknown as RpcClient, p.reference, paystackSecret())) === "paid") {
          return json(req, { error: "We found your earlier payment for this course. You are enrolled.", enrolled: true, paid_reference: p.reference }, 409);
        }
      } catch (e) {
        console.error("start-payment could not recheck", p.reference, e);
      }
    }

    const stamp = Date.now().toString(36).toUpperCase();
    const reference = `TSC-${course.id.toUpperCase()}-${stamp}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const amount = payNaira * 100; // Paystack counts in kobo

    // Free with a 100% coupon: no Paystack step. The database records it, enrolls and counts the use at once.
    if (code && payNaira === 0) {
      const { data: r, error: fe } = await admin.rpc("coupon_free_enroll", {
        p_reference: reference, p_user: user.id, p_email: user.email, p_course: course.id,
        p_cohort: cohort.id, p_code: code, p_discount_kobo: discountNaira * 100,
      });
      if (fe) throw new Error(fe.message);
      if (r === "paid") return json(req, { free: true, reference, course: course.name, cohort: cohort.name, amount_naira: 0 });
      const msg = r === "used_up" ? "This coupon has been used up." : r === "already_used" ? "You have already used this coupon." : "That coupon code is not valid.";
      return json(req, { error: msg, coupon_error: true }, 400);
    }

    const { error: insertError } = await admin.from("payments").insert({
      reference,
      user_id: user.id,
      email: user.email,
      course_id: course.id,
      cohort_id: cohort.id,
      amount_kobo: amount,
      coupon_code: code || null,
      discount_kobo: discountNaira * 100,
    });
    if (insertError) throw new Error(insertError.message);

    let tx: Record<string, any>;
    try {
      tx = await paystackRequest("/transaction/initialize", paystackSecret(), {
        method: "POST",
        body: JSON.stringify({
          email: user.email,
          amount,
          currency: "NGN",
          reference,
          metadata: JSON.stringify({
            user_id: user.id,
            course_id: course.id,
            cohort_id: cohort.id,
            custom_fields: [
              { display_name: "Course", variable_name: "course", value: course.name },
              { display_name: "Cohort", variable_name: "cohort", value: cohort.name },
              ...(code ? [{ display_name: "Coupon", variable_name: "coupon", value: `${code} (${percent}% off)` }] : []),
            ],
          }),
        }),
      });
    } catch (e) {
      await admin
        .from("payments")
        .update({ status: "failed", note: String((e as Error).message).slice(0, 300), updated_at: new Date().toISOString() })
        .eq("reference", reference);
      throw e;
    }

    await admin
      .from("payments")
      .update({ access_code: tx.access_code, updated_at: new Date().toISOString() })
      .eq("reference", reference);

    return json(req, {
      reference,
      access_code: tx.access_code,
      amount_naira: payNaira,
      fee_naira: fee,
      discount_naira: discountNaira,
      coupon: code || null,
      course: course.name,
      cohort: cohort.name,
      test_mode: paystackSecret().startsWith("sk_test_"),
    });
  } catch (e) {
    console.error("start-payment", e);
    return json(req, { error: "We could not start the payment. Please try again in a moment." }, 500);
  }
});
