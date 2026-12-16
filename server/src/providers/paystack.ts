import { createHmac, timingSafeEqual } from "node:crypto";
import { TransferRejected, type PayeeAccount, type Provider, type TransferRequest, type TransferResult, type TransferStatus } from "./types.ts";

/**
 * Paystack Transfers. Amounts are in minor units (kobo, pesewas, cents), as Paystack expects. NGN is the tested rail; other currencies work only where the Paystack account is enabled for them.
 * API: https://paystack.com/docs/api/transfer/
 */
export class PaystackProvider implements Provider {
  readonly name = "paystack";
  constructor(
    private readonly secretKey: string,
    private readonly base = "https://api.paystack.co",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any }> {
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok && json.status !== false, status: res.status, json };
  }

  async resolveAccount(bankCode: string, accountNumber: string) {
    const q = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
    const r = await this.call("GET", `/bank/resolve?${q}`);
    return r.ok ? ((r.json.data?.account_name as string) ?? null) : null;
  }

  async prepareRecipient(p: PayeeAccount) {
    const r = await this.call("POST", "/transferrecipient", {
      type: "nuban",
      name: p.resolvedName ?? p.displayName,
      account_number: p.accountNumber,
      bank_code: p.bankCode,
      currency: p.currency ?? "NGN",
    });
    if (!r.ok) throw new Error(`Paystack could not create the recipient: ${r.json.message ?? r.status}`);
    return r.json.data.recipient_code as string;
  }

  async getBalance(currency = "NGN") {
    const r = await this.call("GET", "/balance");
    if (!r.ok) throw new Error(`Paystack balance failed: ${r.json.message ?? r.status}`);
    const ngn = (r.json.data as { currency: string; balance: number }[]).find((b) => b.currency === currency);
    return ngn?.balance ?? 0;
  }

  async transfer(req: TransferRequest): Promise<TransferResult> {
    if (!req.payee.recipientRef) throw new TransferRejected("Payee has no Paystack recipient");
    // A network error here leaves the outcome unknown, so it is not caught.
    const r = await this.call("POST", "/transfer", {
      source: "balance",
      amount: req.amount,
      recipient: req.payee.recipientRef,
      reference: req.reference,
      reason: req.narration.slice(0, 100),
      currency: req.currency,
    });
    // 4xx means Paystack refused the request: nothing was sent.
    if (!r.ok && r.status >= 400 && r.status < 500) throw new TransferRejected(r.json.message ?? `HTTP ${r.status}`);
    if (!r.ok) throw new Error(`Paystack transfer error: HTTP ${r.status}`);
    return mapStatus(r.json.data?.status);
  }

  async checkTransfer(reference: string) {
    const r = await this.call("GET", `/transfer/verify/${encodeURIComponent(reference)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Paystack verify failed: ${r.json.message ?? r.status}`);
    return mapStatus(r.json.data?.status);
  }

  async parseWebhook(rawBody: string, headers: Headers) {
    const sig = headers.get("x-paystack-signature") ?? "";
    const expected = createHmac("sha512", this.secretKey).update(rawBody).digest("hex");
    if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const body = JSON.parse(rawBody);
    const ev = String(body.event ?? "");
    if (!ev.startsWith("transfer.")) return null;
    const status: Record<string, TransferStatus> = { "transfer.success": "success", "transfer.failed": "failed", "transfer.reversed": "reversed" };
    const s = status[ev];
    if (!s) return null;
    return { reference: String(body.data?.reference ?? ""), status: s, providerStatus: ev };
  }
}

function mapStatus(s: unknown): TransferResult {
  const v = String(s ?? "unknown");
  const map: Record<string, TransferStatus> = { success: "success", failed: "failed", reversed: "reversed", abandoned: "failed", rejected: "failed" };
  return { status: map[v] ?? "pending", providerStatus: v };
}
