import Anthropic from "@anthropic-ai/sdk";
import { httpAgentApi, runRound } from "./loop.ts";
import { ClaudeReviewer } from "./review.ts";

const base = process.env.COUNTERSIGN_API_URL ?? "http://localhost:8787";
const key = process.env.COUNTERSIGN_AGENT_KEY;
if (!key) {
  console.error("Set COUNTERSIGN_AGENT_KEY (create one in the app: Rules, "Hire the agent: make a key").");
  process.exit(1);
}
const minutes = Number(process.env.AGENT_INTERVAL_MINUTES ?? 15);
const reviewer = process.env.AGENT_REVIEW === "off" ? null : new ClaudeReviewer(new Anthropic());
const api = httpAgentApi(base, key);
const once = process.argv.includes("--once");

async function tick() {
  const started = new Date();
  try {
    const r = await runRound(api, { reviewer, reviewFailMode: process.env.AGENT_REVIEW_FAIL_MODE === "open" ? "open" : "closed" });
    console.log(`${started.toISOString()} round done: ${r.paid.length} paid, ${r.proposed.length} for the owner, ${r.held.length} held, ${r.errors.length} errors`);
  } catch (e) {
    console.error(`${started.toISOString()} round failed: ${(e as Error).message}`);
  }
}

await tick();
if (!once) setInterval(tick, minutes * 60 * 1000);
