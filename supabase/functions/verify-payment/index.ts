// Checks a payment with Paystack right after the payment window closes,
// so the student sees their course at once. The webhook does the same job
// in the background, for example when a bank transfer clears later.
import { adminClient, callerFrom, paystackSecret } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { type RpcClient, settle } from "../_shared/paystack.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);

  try {
    const admin = adminClient();
    const user = await callerFrom(req, admin);
    if (!user) return json(req, { error: "Please log in again." }, 401);

    const body = await req.json().catch(() => ({}));
    const reference = String(body?.reference ?? "").trim();
    if (!reference) return json(req, { error: "Missing payment reference." }, 400);

    const { data: pay } = await admin
      .from("payments")
      .select("reference, user_id, status")
      .eq("reference", reference)
      .maybeSingle();
    if (!pay) return json(req, { error: "We could not find that payment." }, 404);

    // Students may check their own payments. The super admin may check any.
    if (pay.user_id !== user.id) {
      const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (me?.role !== "super_admin") return json(req, { error: "We could not find that payment." }, 404);
    }

    if (pay.status === "paid") return json(req, { status: "paid" });

    const status = await settle(admin as unknown as RpcClient, reference, paystackSecret());
    return json(req, { status });
  } catch (e) {
    console.error("verify-payment", e);
    return json(req, { status: "pending", error: "We could not reach Paystack just now. We will keep checking." });
  }
});
