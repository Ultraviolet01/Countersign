import { timingSafeEqual } from "node:crypto";
import { TransferRejected, type PayeeAccount, type Provider, type TransferRequest, type TransferResult, type TransferStatus } from "./types.ts";

/**
 * Flutterwave Transfers, v3 API. Flutterwave takes amounts in major units, so
 * minor units are divided by 100 on the way out and multiplied on the way in.
 * NGN is the tested rail; other currencies depend on the Flutterwave account.
 *
 * Test mode: transfers to the test accounts (Access Bank 044, 0690000031 to
 * 0690000041) stay pending unless the reference ends in a mock suffix, for
 * example `_PMCKDU_1` (succeeds after 1 minute) or `_PMCK_ST_FDU_1` (fails
 * after 1 minute). Set FLW_TEST_REFERENCE_SUFFIX to add one to every transfer.
 * Source: https://developer.flutterwave.com/docs/testing
 */
export class FlutterwaveProvider implements Provider {
  readonly name = "flutterwave";
  constructor(
    private readonly secretKey: string,
    private readonly webhookHash: string,
    private readonly testReferenceSuffix = "",
    private readonly base = "https://api.flutterwave.com/v3",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(method: string, path: string, body?: unknown) {
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.secretKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: any = await res.json().catch(() => ({}));
    return { ok: res.ok && json.status === "success", status: res.status, json };
  }

  /** The reference Flutterwave sees: ours plus the test suffix, if any. */
  ref(reference: string) {
    return reference + this.testReferenceSuffix;
  }

  async resolveAccount(bankCode: string, accountNumber: string) {
    const r = await this.call("POST", "/accounts/resolve", { account_number: accountNumber, account_bank: bankCode });
    return r.ok ? ((r.json.data?.account_name as string) ?? null) : null;
  }

  async prepareRecipient(_p: PayeeAccount) {
    return null; // Flutterwave transfers take the account details directly.
  }

  async getBalance(currency = "NGN") {
    const r = await this.call("GET", `/balances/${encodeURIComponent(currency)}`);
    if (!r.ok) throw new Error(`Flutterwave balance failed: ${r.json.message ?? r.status}`);
    return Math.round(Number(r.json.data?.available_balance ?? 0) * 100);
  }

  async transfer(req: TransferRequest): Promise<TransferResult> {
    const r = await this.call("POST", "/transfers", {
      account_bank: req.payee.bankCode,
      account_number: req.payee.accountNumber,
      amount: req.amount / 100,
      currency: req.currency,
      debit_currency: req.currency,
      narration: req.narration.slice(0, 100),
      reference: this.ref(req.reference),
    });
    if (!r.ok && r.status >= 400 && r.status < 500) throw new TransferRejected(r.json.message ?? `HTTP ${r.status}`);
    if (!r.ok) throw new Error(`Flutterwave transfer error: HTTP ${r.status}`);
    return mapStatus(r.json.data?.status);
  }

  async checkTransfer(reference: string) {
    const q = new URLSearchParams({ reference: this.ref(reference) });
    const r = await this.call("GET", `/transfers?${q}`);
    if (!r.ok) throw new Error(`Flutterwave transfer lookup failed: ${r.json.message ?? r.status}`);
    const t = (r.json.data as any[] | undefined)?.[0];
    return t ? mapStatus(t.status) : null;
  }

  async parseWebhook(rawBody: string, headers: Headers) {
    const got = headers.get("verif-hash") ?? "";
    if (!this.webhookHash || got.length !== this.webhookHash.length || !timingSafeEqual(Buffer.from(got), Buffer.from(this.webhookHash))) {
      return null;
    }
    const body = JSON.parse(rawBody);
    if (body.event !== "transfer.completed") return null;
    const reference = String(body.data?.reference ?? "");
    const ours = this.testReferenceSuffix && reference.endsWith(this.testReferenceSuffix) ? reference.slice(0, -this.testReferenceSuffix.length) : reference;
    const m = mapStatus(body.data?.status);
    return { reference: ours, ...m };
  }
}

function mapStatus(s: unknown): TransferResult {
  const v = String(s ?? "unknown").toUpperCase();
  const map: Record<string, TransferStatus> = { SUCCESSFUL: "success", SUCCESS: "success", FAILED: "failed" };
  return { status: map[v] ?? "pending", providerStatus: v };
}
