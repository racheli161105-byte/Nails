/**
 * Connection to Supabase.
 * Leave both empty → the site runs in DEMO mode (data stays in this browser only).
 * Filled in → real bookings shared by everyone.
 *
 * This is the PUBLISHABLE key: it is meant to be public. What it can do is
 * limited by the row-level security rules and grants in schema.sql.
 * Never put the secret / service_role key in this file.
 */
export const SUPABASE_URL = "https://wbdplutwootctlewrmjk.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_w5o30KyQNA6GmffJqVRgsg_s3f8Zn81";
