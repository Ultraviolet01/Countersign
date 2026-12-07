import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

// In development the app talks to the API through this proxy, so no CORS setup is needed.
const api = process.env.COUNTERSIGN_API_URL ?? "http://localhost:8787";

/**
 * A Content-Security-Policy for the built site: only our own scripts run, so
 * even if text from an invoice ever reached the page as HTML it couldn't
 * execute. The app talks only to its API and Supabase. Build only: Vite's
 * dev server needs inline scripts.
 */
function csp(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const origin = (u?: string) => {
    try {
      return u ? new URL(u).origin : "";
    } catch {
      return "";
    }
  };
  const connect = ["'self'", origin(env.VITE_API_URL), origin(env.VITE_SUPABASE_URL)].filter(Boolean).join(" ");
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    `connect-src ${connect}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  return {
    name: "countersign-csp",
    apply: "build",
    transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />\n    <meta name="referrer" content="strict-origin-when-cross-origin" />`),
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), csp(mode)],
  server: { port: 5173, proxy: { "/v1": api, "/health": api } },
  preview: { port: 4173, proxy: { "/v1": api, "/health": api } },
}));
