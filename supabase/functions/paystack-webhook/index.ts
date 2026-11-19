// Receives Paystack's payment messages.
// Set this address in Paystack under Settings > API Keys & Webhooks:
//   https://<your-project-ref>.supabase.co/functions/v1/paystack-webhook
import { adminClient, paystackSecret } from "../_shared/supabase.ts";
import { isValidSignature, type RpcClient, settle } from "../_shared/paystack.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");

  let secret = "";
  try {
    secret = paystackSecret();
  } catch {
    return new Response("not configured", { status: 500 });
  }

  // Check the signature on the exact bytes Paystack sent, before trusting anything in them.
  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await isValidSignature(raw, req.headers.get("x-paystack-signature"), secret))) {
    return new Response("invalid signature", { status: 401 });
  }

  let event: any;
  try {
    event = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response("invalid body", { status: 400 });
  }

  const reference = event?.data?.reference ? String(event.data.reference) : "";
  if (event?.event === "charge.success" && reference) {
    try {
      // Never trust the message's amount: settle() asks Paystack again and checks the price.
      const result = await settle(adminClient() as unknown as RpcClient, reference, secret);
      console.log("charge.success", reference, result);
    } catch (e) {
      console.error("webhook could not record", reference, e);
      return new Response("try again later", { status: 500 }); // Paystack will send it again
    }
  }

  return new Response("ok", { status: 200 });
});
