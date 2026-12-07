import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the app talks to the API through this proxy, so no CORS setup is needed.
const api = process.env.COUNTERSIGN_API_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/v1": api, "/health": api } },
  preview: { port: 4173, proxy: { "/v1": api, "/health": api } },
});
