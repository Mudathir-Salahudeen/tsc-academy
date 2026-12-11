// Re-checks unfinished payments with Paystack and records any that went through.
// Runs every 5 minutes from the database scheduler, so a payment is never lost when
// the student's network drops or Paystack's webhook message does not arrive.
// Callers: the scheduler (x-sweep-key header), the super admin (all payments),
// or a logged-in student (only their own payments).
import { adminClient, callerFrom, paystackSecret } from "../_shared/supabase.ts";
import { json, preflight } from "../_shared/http.ts";
import { type RpcClient, settle } from "../_shared/paystack.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Use POST" }, 405);

  try {
    const admin = adminClient();
    let all = false;
    let userId: string | null = null;

    const key = req.headers.get("x-sweep-key");
    if (key) {
      const { data: ok } = await admin.rpc("sweep_key_ok", { k: key });
      if (ok !== true) return json(req, { error: "Not allowed" }, 401);
      all = true;
    } else {
      const user = await callerFrom(req, admin);
      if (!user) return json(req, { error: "Please log in again." }, 401);
      const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
      all = me?.role === "super_admin";
      userId = user.id;
    }

    const since = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString();
    let q = admin.from("payments").select("reference, user_id").eq("status", "pending").gte("created_at", since)
      .order("created_at", { ascending: false }).limit(50);
    if (!all && userId) q = q.eq("user_id", userId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);

    const secret = paystackSecret();
    const paid: string[] = [];
    let checked = 0;
    for (const r of rows ?? []) {
      try {
        const s = await settle(admin as unknown as RpcClient, r.reference, secret);
        checked++;
        if (s === "paid") paid.push(r.reference);
      } catch (e) {
        console.error("sweep could not check", r.reference, e);
      }
    }
    if (paid.length) console.log("sweep recorded paid", paid.join(","));
    return json(req, { checked, paid: paid.length, references: paid });
  } catch (e) {
    console.error("sweep-payments", e);
    return json(req, { error: "Could not check payments just now." }, 500);
  }
});
