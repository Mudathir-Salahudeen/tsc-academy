// Public settings for the live site. Everything here is safe to publish:
// the publishable key only allows what the database security rules allow.
// Never put a secret key, service_role key or Paystack secret key in this file.
//
// Empty supabaseUrl or supabaseKey = demo mode (example data, no real accounts or payments).
window.TSC_CONFIG = {
  supabaseUrl: "https://ybyruvzskszfistpgrar.supabase.co",
  supabaseKey: "sb_publishable_b5khHLc0N7EtVQ9uNcmRGA_3OeVzmf1",
  // Fallback only. The payment step asks the server which Paystack key is set and shows the
  // "test mode" note only for an sk_test_ key, so nothing here needs changing when you go live.
  testMode: true
};
