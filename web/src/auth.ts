// Sign-in. With Supabase configured, an email link; without it, demo mode,
// which works only when the API runs with ALLOW_DEV_AUTH=1.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { setToken } from "./api.ts";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const supabase: SupabaseClient | null = url && anon ? createClient(url, anon) : null;
export const demoMode = !supabase;

const DEMO_KEY = "countersign.demo";

/** Restore a session. Returns true when signed in. */
export async function restore(): Promise<boolean> {
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    const t = data.session?.access_token;
    if (t) setToken(t);
    supabase.auth.onAuthStateChange((_e, s) => setToken(s?.access_token ?? ""));
    return Boolean(t);
  }
  const demo = localStorage.getItem(DEMO_KEY);
  if (demo) setToken(demo);
  return Boolean(demo);
}

export async function sendLink(email: string) {
  if (!supabase) throw new Error("Sign-in is not configured");
  const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: `${location.origin}/#/app` } });
  if (error) throw error;
}

/** Demo mode: every visitor shares the demo owner seeded by `npm run seed:demo`. */
export function enterDemo(user = "demo-owner") {
  const t = `dev:${user}`;
  localStorage.setItem(DEMO_KEY, t);
  setToken(t);
}

export async function signOut() {
  if (supabase) await supabase.auth.signOut();
  localStorage.removeItem(DEMO_KEY);
  setToken("");
}
