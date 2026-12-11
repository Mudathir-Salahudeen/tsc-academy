// Paystack helpers shared by the payment functions.
// No third-party imports, so this file can be tested on its own.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Call the Paystack API with the secret key and return the `data` part of the reply. */
export async function paystackRequest(
  path: string,
  secret: string,
  init: RequestInit = {},
  fetchImpl: FetchLike = fetch,
): Promise<Record<string, any>> {
  const res = await fetchImpl(`https://api.paystack.co${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    // Paystack did not send JSON
  }
  if (!res.ok || !body || body.status !== true) {
    throw new Error(body?.message ? `Paystack: ${body.message}` : `Paystack request failed (${res.status})`);
  }
  return body.data ?? {};
}

/** Hex HMAC-SHA512 of the raw request body, the way Paystack signs its messages. */
export async function hmacSha512Hex(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body as unknown as BufferSource));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when the x-paystack-signature header matches the body. Compares in constant time. */
export async function isValidSignature(body: Uint8Array, signature: string | null, secret: string): Promise<boolean> {
  if (!signature || !secret) return false;
  const expected = await hmacSha512Hex(secret, body);
  const given = signature.trim().toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** The one Supabase client method settle() needs, so tests can pass a stand-in. */
export interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export type SettleResult = "paid" | "pending" | "failed" | "review" | "refunded" | "unknown";

/**
 * Ask Paystack for the true state of a payment and record it in the database.
 * Safe to call many times for the same payment.
 */
export async function settle(
  db: RpcClient,
  reference: string,
  secret: string,
  fetchImpl: FetchLike = fetch,
): Promise<SettleResult> {
  const tx = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`, secret, {}, fetchImpl);

  if (tx.status === "success") {
    // When the customer pays Paystack's charge (for example on bank transfers), `amount` includes
    // that charge and `requested_amount` is the price we asked for. Compare the price we asked for,
    // as long as the total paid covers it.
    const total = Number(tx.amount);
    const requested = Number(tx.requested_amount);
    const priced = Number.isFinite(requested) && requested > 0 && total >= requested ? requested : total;
    const { data, error } = await db.rpc("fulfil_payment", {
      p_reference: reference,
      p_amount_kobo: priced,
      p_currency: String(tx.currency ?? ""),
      p_paystack_id: tx.id ?? null,
      p_channel: tx.channel ?? null,
      p_paid_at: tx.paid_at ?? tx.paidAt ?? null,
    });
    if (error) throw new Error(error.message);
    return data as SettleResult;
  }

  if (tx.status === "failed" || tx.status === "reversed") {
    const { data, error } = await db.rpc("fail_payment", { p_reference: reference, p_paystack_status: tx.status });
    if (error) throw new Error(error.message);
    return data as SettleResult;
  }

  // abandoned, ongoing, pending, processing or queued: the customer may still finish paying.
  return "pending";
}
