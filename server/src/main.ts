import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { createApi } from "./api.ts";
import { ownerVerifierFromEnv } from "./auth.ts";
import { embedded, migrate, postgres, type Db } from "./db/index.ts";
import { ClaudeInvoiceReader } from "./invoices.ts";
import { providerFromEnv } from "./providers/index.ts";
import { Countersign, type NotifyEvent } from "./service.ts";
import { runHostedRounds } from "./agent/hosted.ts";
import { CountersignBot, TelegramClient } from "./telegram/bot.ts";

const env = process.env;
const db: Db = env.DATABASE_URL ? postgres(env.DATABASE_URL) : await embedded();
if (!env.DATABASE_URL) console.warn("No DATABASE_URL: using an in-memory database. Data is lost on restart.");
await migrate(db);

let bot: CountersignBot | null = null;
const notify = async (companyId: string, ev: NotifyEvent) => {
  await bot?.notify(companyId, ev);
};
const provider = providerFromEnv();
const cs = new Countersign(db, provider, () => new Date(), notify);

if (env.TELEGRAM_BOT_TOKEN) {
  const tg = new TelegramClient(env.TELEGRAM_BOT_TOKEN);
  bot = new CountersignBot(cs, tg, env.WEB_ORIGIN?.split(",")[0] ?? null);
  void bot.start();
  // The command menu Telegram shows next to the message box.
  void tg
    .call("setMyCommands", {
      commands: [
        { command: "pending", description: "Bills waiting for your countersignature" },
        { command: "due", description: "Bills due in the next 14 days" },
        { command: "forecast", description: "Balance against bills, next 14 days" },
        { command: "balance", description: "Payout account balance" },
        { command: "pause", description: "Stop every payment (unpause in the app)" },
        { command: "link", description: "Link a company: /link CODE from the app" },
      ],
    })
    .catch((e) => console.warn("Telegram command menu not set:", e instanceof Error ? e.message : e));
  console.log("Telegram bot is listening.");
}

if (env.NODE_ENV === "production" && !env.WEB_ORIGIN) {
  console.warn("WEB_ORIGIN is not set: the API answers browsers from any site. Set it to the web app's address.");
}

const anthropicConfigured = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE);
const app = createApi({
  cs,
  verifyOwner: ownerVerifierFromEnv(),
  invoices: anthropicConfigured ? new ClaudeInvoiceReader(new Anthropic()) : undefined,
  webOrigin: env.WEB_ORIGIN,
});

// Check pending transfers with the provider, in case a webhook is missed. The demo bank sends no
// webhooks, so it is checked more often.
const reconcileMs = Number(env.RECONCILE_SECONDS ?? (provider.name === "demo" ? 10 : 60)) * 1000;
setInterval(() => {
  cs.reconcile(reconcileMs).catch((e) => console.error("reconcile failed:", (e as Error).message));
}, reconcileMs);

// Warn the owner before things bite: agent key ending, money running short. Each alert is sent once.
const sweep = () => cs.sweepAlerts().catch((e) => console.error("alert sweep failed:", (e as Error).message));
setInterval(sweep, Number(env.ALERT_SWEEP_MINUTES ?? 15) * 60_000);
setTimeout(sweep, 10_000);

// Hosted agents: for companies that let Countersign run their agent, check what is due on a timer.
const hostedMs = Number(env.AGENT_INTERVAL_MINUTES ?? 15) * 60_000;
const hosted = () => runHostedRounds(cs).catch((e) => console.error("hosted agent round failed:", (e as Error).message));
setInterval(hosted, hostedMs);
setTimeout(hosted, 15_000);

const port = Number(env.PORT ?? 8787);
serve({ fetch: app.fetch, port });
console.log(`Countersign API on :${port} (payouts: ${provider.name})`);
