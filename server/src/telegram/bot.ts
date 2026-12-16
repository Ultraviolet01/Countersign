/**
 * Telegram: where the owner countersigns. A chat is linked to a company with
 * a one-time code the signed-in owner creates in the app, so only the
 * owner's chat can approve. Every approval asks once more before money moves.
 */
import { money } from "../currency.ts";
import type { Countersign, NotifyEvent, Proposal } from "../service.ts";

type Button = { text: string; callback_data?: string; url?: string };

export class TelegramClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
    return json.result;
  }

  send(chatId: string, text: string, rows?: Button[][]) {
    return this.call("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", reply_markup: rows ? { inline_keyboard: rows } : undefined });
  }

  edit(chatId: string, messageId: number, text: string, rows?: Button[][]) {
    return this.call("editMessageText", { chat_id: chatId, message_id: messageId, text, parse_mode: "HTML", reply_markup: { inline_keyboard: rows ?? [] } });
  }

  answer(callbackId: string, text?: string) {
    return this.call("answerCallbackQuery", { callback_query_id: callbackId, text });
  }
}

/** Escape text for Telegram's HTML mode. Payee names and notes come from invoices. */
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const REASONS: Record<string, string> = {
  new_payee: "New payee you have not approved",
  name_mismatch: "Bank's name on the account does not match",
  long_overdue: "Over 30 days overdue",
  over_per_payment_cap: "Over your per-payment limit",
  over_daily_cap: "Over your daily limit",
  too_many_payments: "Too many payments today",
  unusual_amount: "Much higher than usual for this payee",
  insufficient_balance: "Not enough money in the account",
  below_cash_buffer: "Would go below your cash buffer",
  foreign_currency: "It is in another currency than your limits",
  agent_flagged: "The agent's check flagged it",
};

type Chat = { id: number; type?: string };
type Update = {
  update_id: number;
  message?: { chat: Chat; from?: { id: number }; text?: string };
  callback_query?: { id: string; from?: { id: number }; data?: string; message?: { chat: Chat; message_id: number } };
};

/** Wrong link codes a chat may send before it has to wait. */
export const LINK_TRIES = 5;
const LINK_WINDOW_MS = 15 * 60 * 1000;

export class CountersignBot {
  private offset = 0;
  private running = false;
  /** When each chat last sent a wrong link code. */
  private readonly wrongCodes = new Map<string, number[]>();

  constructor(
    private readonly cs: Countersign,
    private readonly tg: TelegramClient,
    private readonly appUrl: string | null = null,
    private readonly nowMs: () => number = Date.now,
  ) {}

  // ------------------------------------------------------------ alerts

  /** Plug into Countersign's `notify`. */
  notify = async (companyId: string, ev: NotifyEvent) => {
    const company = await this.cs.company(companyId);
    if (!company.telegram_chat_id) return;
    if (ev.type === "proposal") {
      const p = (await this.cs.proposals(companyId)).find((x) => x.id === ev.proposalId);
      if (p) await this.sendProposal(company.telegram_chat_id, company.name, p);
    } else if (ev.type === "agent_key_expiring" || ev.type === "agent_key_expired") {
      const day = ev.expiresAt.toISOString().slice(0, 10);
      await this.tg.send(
        company.telegram_chat_id,
        ev.type === "agent_key_expiring"
          ? `⏳ <b>Agent key ends soon</b> · ${esc(company.name)}
The key "${esc(ev.label)}" stops working on ${day}. Create a new one in the app so bills keep getting paid.`
          : `⛔ <b>The agent has stopped</b> · ${esc(company.name)}
Its key "${esc(ev.label)}" ended on ${day}, so no bills are being paid. Create a new key in the app.`,
        this.appUrl ? [[{ text: "Open Countersign", url: this.appUrl }]] : undefined,
      );
    } else if (ev.type === "shortfall") {
      const list = ev.bills.slice(0, 5).map((b) => `• ${esc(b.payee)} · ${money(b.amount, company.currency)}${b.critical ? " (critical)" : ""}`).join("\n");
      await this.tg.send(
        company.telegram_chat_id,
        `📉 <b>Money runs short on ${ev.date}</b> · ${esc(company.name)}
After that day's bills the balance would be ${money(ev.balanceAfter, company.currency)}, under your ${money(ev.cashBuffer, company.currency)} cash buffer.
${list}
Top up before then, or the agent will hold these for you.`,
      );
    } else {
      const pm = (await this.cs.payments(companyId)).find((x) => x.id === ev.paymentId);
      if (pm) {
        await this.tg.send(
          company.telegram_chat_id,
          `❌ <b>Payment failed</b> · ${esc(company.name)}\n${esc(pm.payee_name)} · ${money(pm.amount, pm.currency)}\n${esc(pm.failure_reason ?? pm.provider_status ?? "")}\nThe bill is free to pay again.`,
        );
      }
    }
  };

  private proposalText(companyName: string, p: Awaited<ReturnType<Countersign["proposals"]>>[number]) {
    const lines = [
      `✍️ <b>Countersign needed</b> · ${esc(companyName)}`,
      ``,
      `<b>${esc(p.payee_name)}</b> · ${money(p.amount, p.currency)}`,
      p.memo ? esc(p.memo) : "",
      ``,
      `<b>Why it waits for you:</b> ${esc(REASONS[p.reason_code] ?? p.reason_code)}`,
      p.note ? `<i>${esc(p.note)}</i>` : "",
    ];
    if (p.resolved_name && p.name_check !== "match") {
      lines.push(``, `⚠️ The bank says this account belongs to <b>${esc(p.resolved_name)}</b>.`);
    }
    return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
  }

  private async sendProposal(chatId: string, companyName: string, p: Awaited<ReturnType<Countersign["proposals"]>>[number]) {
    await this.tg.send(chatId, this.proposalText(companyName, p), [
      [{ text: `✍️ Countersign ${money(p.amount, p.currency)}`, callback_data: `ap:${p.id}` }],
      [
        { text: "Reject", callback_data: `rj:${p.id}` },
        { text: "Reject and block payee", callback_data: `bk:${p.id}` },
      ],
    ]);
  }

  // ----------------------------------------------------------- updates

  async handle(u: Update) {
    if (u.message?.text) {
      // Only a one-to-one chat with the owner. In a group, everyone in it could countersign.
      if (u.message.chat.type !== "private" || u.message.from?.id !== u.message.chat.id) {
        return this.tg.send(String(u.message.chat.id), "For safety I only work in a private chat with you. Open a direct chat with me and link it there.");
      }
      return this.onText(String(u.message.chat.id), u.message.text.trim());
    }
    if (u.callback_query) {
      const q = u.callback_query;
      if (q.message?.chat.type !== "private" || q.from?.id !== q.message.chat.id) return this.tg.answer(q.id, "Only the owner's private chat can do this.");
      return this.onButton(q);
    }
  }

  private async onText(chatId: string, text: string) {
    const [cmd = "", arg = ""] = text.split(/\s+/, 2);
    const command = cmd.toLowerCase().replace(/@.*$/, "");
    // "/start CODE" is what Telegram sends when the owner taps the app's t.me/<bot>?start=CODE link.
    if (command === "/link" || (command === "/start" && arg)) {
      const now = this.nowMs();
      const tries = (this.wrongCodes.get(chatId) ?? []).filter((t) => t > now - LINK_WINDOW_MS);
      if (tries.length >= LINK_TRIES) return this.tg.send(chatId, "Too many wrong codes. Wait 15 minutes, then create a new code in the app.");
      const co = arg ? await this.cs.linkTelegram(arg, chatId) : null;
      if (!co) {
        this.wrongCodes.set(chatId, [...tries, now]);
        return this.tg.send(chatId, "That code is wrong or has expired. Create a new one in the app.");
      }
      this.wrongCodes.delete(chatId);
      if (co.previous_chat_id) {
        // The chat that could countersign until now hears that it no longer can, in case this wasn't the owner.
        await this.tg
          .send(co.previous_chat_id, `🔁 <b>Telegram moved</b> · ${esc(co.name)}\nAlerts and countersigning for this company now go to another chat. If that wasn't you, open the app, link Telegram again, and check Activity.`)
          .catch(() => {});
      }
      return this.tg.send(chatId, `✅ Linked to <b>${esc(co.name)}</b>. Bills that need you will arrive here.`);
    }
    const companies = await this.cs.companiesForChat(chatId);
    if (companies.length === 0) {
      return this.tg.send(chatId, "Hi, I'm Countersign. Your agent pays your bills inside your limits, and anything else comes here for you to countersign.\n\nTo start, open the app, press Link Telegram (on the Overview checklist or in Rules), and send me the code: <code>/link CODE</code>");
    }
    if (command === "/balance") {
      const lines: string[] = [];
      for (const co of companies) lines.push(`💰 ${esc(co.name)}: <b>${money(await this.cs.balance(co.currency), co.currency)}</b>`);
      return this.tg.send(chatId, lines.join("\n"));
    }
    if (command === "/pending") {
      let any = false;
      for (const co of companies) {
        for (const p of await this.cs.proposals(co.id, "open")) {
          any = true;
          await this.sendProposal(chatId, co.name, p);
        }
      }
      return any ? undefined : this.tg.send(chatId, "Nothing is waiting for you. ✅");
    }
    if (command === "/due") {
      const lines: string[] = [];
      for (const co of companies) {
        for (const it of await this.cs.due(co.id, 14)) {
          lines.push(`${it.dueAt.toISOString().slice(0, 10)} · ${esc(it.payee.display_name)} · ${money(it.bill.amount, it.bill.currency)} · ${esc(it.decision.message)}`);
        }
      }
      return this.tg.send(chatId, lines.length ? `<b>Next 14 days</b>\n${lines.join("\n")}` : "No bills due in the next 14 days.");
    }
    if (command === "/pause") {
      // Telegram can make things stricter, never looser: unpausing is done in the app.
      for (const co of companies) await this.cs.setPaused(co.id, `telegram:${chatId}`, true);
      return this.tg.send(chatId, `⏸ <b>Paused.</b> The agent will pay nothing until you unpause in the app.`);
    }
    if (command === "/forecast") {
      const lines: string[] = [];
      for (const co of companies) {
        const f = await this.cs.forecast(co.id, 14);
        lines.push(`<b>${esc(co.name)}</b> · now ${money(f.balance, co.currency)}`);
        for (const day of f.days.filter((x) => x.bills.length)) lines.push(`${day.date} · out ${money(day.out, co.currency)} · left ${money(day.balanceAfter, co.currency)}`);
        lines.push(f.shortfall ? `⚠️ Under your cash buffer on ${f.shortfall.date}.` : `✅ Stays above your cash buffer.`);
      }
      return this.tg.send(chatId, lines.join("\n"));
    }
    return this.tg.send(chatId, "Commands: /pending, /due, /forecast, /balance, /pause");
  }

  private async onButton(q: NonNullable<Update["callback_query"]>) {
    const chatId = String(q.message?.chat.id ?? "");
    const messageId = q.message?.message_id ?? 0;
    const [action, id = ""] = (q.data ?? "").split(":", 2);
    const found = await this.findForChat(chatId, id);
    if (!found) return this.tg.answer(q.id, "That request is not available.");
    const { companyId, companyName, proposal } = found;
    const actor = `telegram:${chatId}`;
    if (proposal.status !== "open") {
      await this.tg.answer(q.id, `Already ${proposal.status}.`);
      return this.tg.edit(chatId, messageId, `${this.proposalText(companyName, proposal)}\n\n<b>Already ${proposal.status}.</b>`);
    }
    try {
      if (action === "ap") {
        // One more tap before money moves.
        await this.tg.answer(q.id);
        return this.tg.edit(chatId, messageId, `${this.proposalText(companyName, proposal)}\n\n<b>Pay ${esc(proposal.payee_name)} ${money(proposal.amount, proposal.currency)} now?</b>`, [
          [{ text: `Yes, pay ${money(proposal.amount, proposal.currency)}`, callback_data: `cf:${proposal.id}` }],
          [{ text: "Not now", callback_data: `bx:${proposal.id}` }],
        ]);
      }
      if (action === "cf") {
        const pay = await this.cs.approve(companyId, actor, proposal.id, "Countersigned on Telegram");
        await this.tg.answer(q.id, "Countersigned");
        return this.tg.edit(chatId, messageId, `${this.proposalText(companyName, proposal)}\n\n✅ <b>Countersigned.</b> Payment ${pay.status === "failed" ? "failed: " + esc(pay.failure_reason ?? "") : "sent"}.`);
      }
      if (action === "bx") {
        await this.tg.answer(q.id);
        return this.sendProposal(chatId, companyName, proposal).then(() => this.tg.edit(chatId, messageId, `${this.proposalText(companyName, proposal)}\n\nStill waiting for you.`));
      }
      if (action === "rj" || action === "bk") {
        await this.cs.reject(companyId, actor, proposal.id, action === "bk" ? "Rejected and payee blocked on Telegram" : "Rejected on Telegram", action === "bk");
        await this.tg.answer(q.id, action === "bk" ? "Rejected, payee blocked" : "Rejected");
        return this.tg.edit(chatId, messageId, `${this.proposalText(companyName, proposal)}\n\n🚫 <b>Rejected${action === "bk" ? " and payee blocked" : ""}.</b> Nothing was paid.`);
      }
      return this.tg.answer(q.id);
    } catch (e) {
      return this.tg.answer(q.id, (e as Error).message.slice(0, 190));
    }
  }

  private async findForChat(chatId: string, proposalId: string) {
    for (const co of await this.cs.companiesForChat(chatId)) {
      const p = (await this.cs.proposals(co.id)).find((x) => x.id === proposalId);
      if (p) return { companyId: co.id, companyName: co.name, proposal: p as Proposal & typeof p };
    }
    return null;
  }

  // ----------------------------------------------------------- polling

  async start() {
    this.running = true;
    while (this.running) {
      try {
        const updates = await this.tg.call<Update[]>("getUpdates", { offset: this.offset, timeout: 30, allowed_updates: ["message", "callback_query"] });
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.handle(u).catch((e) => console.error("telegram update failed:", (e as Error).message));
        }
      } catch (e) {
        console.error("telegram poll failed:", (e as Error).message);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  stop() {
    this.running = false;
  }
}
