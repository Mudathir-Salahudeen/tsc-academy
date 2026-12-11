// Run with:  deno test supabase/tests/paystack.test.ts
import nodeAssert from "node:assert/strict";
import { hmacSha512Hex, isValidSignature, paystackRequest, type RpcClient, settle } from "../functions/_shared/paystack.ts";

const assert = (value: unknown) => nodeAssert.ok(value);
const assertEquals = (actual: unknown, expected: unknown) => nodeAssert.deepEqual(actual, expected);
async function assertRejects(fn: () => Promise<unknown>, _type: unknown, message: string) {
  await nodeAssert.rejects(fn, (e: Error) => e.message.includes(message));
}

const SECRET = "sk_test_example_secret";
const BODY = new TextEncoder().encode('{"event":"charge.success","data":{"reference":"TSC-DA-1","amount":10000000}}');
// Worked out separately with Python's hmac module.
const KNOWN =
  "6b57ee0f7d500450785ea9fe160d33919594546b31fbc5e6859a73298a7b4be1d132dc88b692dc335cf22de15154076f1b32a5722d0c5ab99f00839d3e9a0f3a";

function fakeFetch(reply: unknown, status = 200, seen: { url?: string; auth?: string } = {}) {
  return (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.auth = new Headers(init?.headers).get("Authorization") ?? "";
    return Promise.resolve(new Response(JSON.stringify(reply), { status }));
  };
}

function fakeDb(result: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const db: RpcClient = {
    rpc(fn, args) {
      calls.push({ fn, args });
      return Promise.resolve({ data: result, error: null });
    },
  };
  return { db, calls };
}

Deno.test("signature: matches Paystack's HMAC-SHA512", async () => {
  assertEquals(await hmacSha512Hex(SECRET, BODY), KNOWN);
  assert(await isValidSignature(BODY, KNOWN, SECRET));
  assert(await isValidSignature(BODY, KNOWN.toUpperCase(), SECRET));
});

Deno.test("signature: rejects a wrong key, a changed body or no header", async () => {
  assert(!(await isValidSignature(BODY, KNOWN, "sk_test_other")));
  assert(!(await isValidSignature(new TextEncoder().encode('{"event":"charge.success"}'), KNOWN, SECRET)));
  assert(!(await isValidSignature(BODY, null, SECRET)));
  assert(!(await isValidSignature(BODY, "abc", SECRET)));
});

Deno.test("paystackRequest: sends the secret key and returns data", async () => {
  const seen: { url?: string; auth?: string } = {};
  const data = await paystackRequest("/transaction/verify/R1", SECRET, {}, fakeFetch({ status: true, data: { id: 9 } }, 200, seen));
  assertEquals(data.id, 9);
  assertEquals(seen.url, "https://api.paystack.co/transaction/verify/R1");
  assertEquals(seen.auth, `Bearer ${SECRET}`);
});

Deno.test("paystackRequest: turns a Paystack error into a clear message", async () => {
  await assertRejects(
    () => paystackRequest("/x", SECRET, {}, fakeFetch({ status: false, message: "Invalid key" }, 401)),
    Error,
    "Paystack: Invalid key",
  );
});

Deno.test("settle: a successful payment is recorded with Paystack's own amount", async () => {
  const { db, calls } = fakeDb("paid");
  const tx = { status: "success", amount: 10000000, currency: "NGN", id: 55, channel: "bank_transfer", paid_at: "2026-12-01T10:00:00Z" };
  const result = await settle(db, "TSC-DA-1", SECRET, fakeFetch({ status: true, data: tx }));
  assertEquals(result, "paid");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].fn, "fulfil_payment");
  assertEquals(calls[0].args.p_amount_kobo, 10000000);
  assertEquals(calls[0].args.p_channel, "bank_transfer");
});

Deno.test("settle: Paystack's charge paid by the customer is not mistaken for a wrong price", async () => {
  const { db, calls } = fakeDb("paid");
  const tx = { status: "success", amount: 10153, requested_amount: 10000, currency: "NGN", id: 56, channel: "bank_transfer" };
  await settle(db, "TSC-DA-2", SECRET, fakeFetch({ status: true, data: tx }));
  assertEquals(calls[0].args.p_amount_kobo, 10000);
});

Deno.test("settle: paying less than the asked price still fails the price check", async () => {
  const { db, calls } = fakeDb("review");
  const tx = { status: "success", amount: 9000, requested_amount: 10000, currency: "NGN", id: 57 };
  await settle(db, "TSC-DA-3", SECRET, fakeFetch({ status: true, data: tx }));
  assertEquals(calls[0].args.p_amount_kobo, 9000);
});

Deno.test("settle: a failed payment is marked failed", async () => {
  const { db, calls } = fakeDb("failed");
  const result = await settle(db, "R2", SECRET, fakeFetch({ status: true, data: { status: "failed" } }));
  assertEquals(result, "failed");
  assertEquals(calls[0].fn, "fail_payment");
});

Deno.test("settle: an unfinished payment stays pending and writes nothing", async () => {
  for (const status of ["abandoned", "ongoing", "pending", "processing", "queued"]) {
    const { db, calls } = fakeDb("x");
    assertEquals(await settle(db, "R3", SECRET, fakeFetch({ status: true, data: { status } })), "pending");
    assertEquals(calls.length, 0);
  }
});

Deno.test("settle: a database error is not hidden", async () => {
  const db: RpcClient = { rpc: () => Promise.resolve({ data: null, error: { message: "boom" } }) };
  await assertRejects(
    () => settle(db, "R4", SECRET, fakeFetch({ status: true, data: { status: "success", amount: 1, currency: "NGN" } })),
    Error,
    "boom",
  );
});
