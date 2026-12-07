// Sign-in. With Supabase configured, "Continue with Google"; without it, demo mode,
// which works only when the API runs with ALLOW_DEV_AUTH=1.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { setToken } from "./api.ts";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
// PKCE puts the sign-in code in the query string (?code=…), so it never collides with the app's #/ routes.
export const supabase: SupabaseClient | null = url && anon ? createClient(url, anon, { auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true } }) : null;
export const demoMode = !supabase;

const DEMO_KEY = "countersign.demo";
const AFTER_KEY = "countersign.after";

export interface Me {
  name: string;
  email: string | null;
  avatar: string | null;
}
let me: Me | null = null;
export const whoAmI = () => me;

/** Restore a session (finishing a Google sign-in if we just came back from one). Returns true when signed in. */
export async function restore(): Promise<boolean> {
  if (supabase) {
    const { data, error } = await supabase.auth.getSession();
    if (error) signInError = error.message;
    const s = data.session;
    if (s) setToken(s.access_token);
    me = s ? fromUser(s.user) : null;
    supabase.auth.onAuthStateChange((_e, next) => {
      setToken(next?.access_token ?? "");
      me = next ? fromUser(next.user) : null;
    });
    // Back from Google: drop ?code=… and return to where the owner was going.
    const q = new URLSearchParams(location.search);
    const after = localStorage.getItem(AFTER_KEY);
    if (q.has("code") || q.has("error") || after) {
      if (q.get("error_description")) signInError = q.get("error_description");
      localStorage.removeItem(AFTER_KEY);
      history.replaceState(null, "", location.pathname + (after ?? location.hash));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
    return Boolean(s);
  }
  const demo = localStorage.getItem(DEMO_KEY);
  if (demo) setToken(demo);
  me = demo ? { name: "Demo owner", email: null, avatar: null } : null;
  return Boolean(demo);
}

/** Why the last Google sign-in failed, if it did. Read once. */
let signInError: string | null = null;
export const takeSignInError = () => {
  const e = signInError;
  signInError = null;
  return e;
};

function fromUser(u: { email?: string; user_metadata?: Record<string, unknown> }): Me {
  const m = u.user_metadata ?? {};
  const name = (m.full_name ?? m.name ?? u.email ?? "You") as string;
  return { name, email: u.email ?? null, avatar: typeof m.avatar_url === "string" ? m.avatar_url : null };
}

/** Send the owner to Google, then back here. `select_account` lets them pick which Google account. */
export async function signInWithGoogle() {
  if (!supabase) throw new Error("Google sign-in is not configured on this copy");
  localStorage.setItem(AFTER_KEY, location.hash.startsWith("#/app") ? location.hash : "#/app");
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: "select_account" } },
  });
  if (error) throw error;
}

/** Demo mode: every visitor shares the demo owner seeded by `npm run seed:demo`. */
export function enterDemo(user = "demo-owner") {
  const t = `dev:${user}`;
  localStorage.setItem(DEMO_KEY, t);
  setToken(t);
  me = { name: "Demo owner", email: null, avatar: null };
}

export async function signOut() {
  if (supabase) await supabase.auth.signOut();
  localStorage.removeItem(DEMO_KEY);
  localStorage.removeItem("countersign.company");
  setToken("");
  me = null;
}
