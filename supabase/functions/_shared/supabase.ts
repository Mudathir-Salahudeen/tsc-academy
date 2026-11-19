import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

function firstKey(json: string | undefined): string | undefined {
  if (!json) return undefined;
  try {
    const keys = JSON.parse(json) as Record<string, string>;
    return keys.default ?? Object.values(keys)[0];
  } catch {
    return undefined;
  }
}

/** The server key that may bypass row level security. Never sent to the browser. */
export function serviceKey(): string {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || firstKey(Deno.env.get("SUPABASE_SECRET_KEYS"));
  if (!key) throw new Error("The Supabase service key is missing from the function environment");
  return key;
}

export function adminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is missing from the function environment");
  return createClient(url, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The signed-in person who called the function, or null if the login token is missing or invalid. */
export async function callerFrom(req: Request, admin: SupabaseClient): Promise<User | null> {
  const header = req.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

/** Paystack secret key, set in Supabase under Edge Functions > Secrets. */
export function paystackSecret(): string {
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret) throw new Error("PAYSTACK_SECRET_KEY is not set");
  return secret;
}
