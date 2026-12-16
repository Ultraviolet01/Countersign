import { TransferRejected, type PayeeAccount, type Provider, type TransferRequest, type TransferResult, type TransferStatus } from "./types.ts";

/**
 * A pretend bank for demos and tests. It knows a handful of made-up accounts
 * and their registered names, holds a balance in memory and settles every
 * transfer after `settleMs`. Nothing real moves. Label it as demo data
 * wherever it is shown.
 */
export const DEMO_ACCOUNTS: Record<string, string> = {
  // bankCode:accountNumber -> name the "bank" holds
  "058:0123456789": "NORTHWIND HOSTING LIMITED",
  "044:0234567891": "ADEOLA PROPERTIES LTD",
  "011:3045678912": "BRIGHTPATH INTERNET SERVICES",
  "057:2056789123": "FUNMILAYO ADEBAYO",
  "033:2067891234": "IBRAHIM MUSA",
  "232:0078912345": "LAGOS POWER AND UTILITIES",
  // the scam account a fake "we changed our bank details" invoice points to
  "50211:5091234567": "CHINEDU OKAFOR",
  // made-up accounts in other currencies
  "GCB:1400123456": "AKOSUA MENSAH VENTURES",
  "ECO:1400234567": "KOFI ASANTE",
  "KCB:1100345678": "NAIROBI OFFICE PARKS LTD",
  "EQT:1100456789": "WANJIKU KAMAU",
  "ABS:4100567890": "CAPE TOWN COWORKING (PTY) LTD",
  "FNB:6200678901": "THABO MOKOENA",
  "CHS:8800789012": "NORTHWIND HOSTING LLC",
  "BOA:8800890123": "MAPLE STREET PROPERTIES LLC",
  "BAR:2000901234": "LONDON DESK CO LTD",
  "DEU:3000012345": "BERLIN CLOUD GMBH",
};

export class DemoProvider implements Provider {
  readonly name = "demo";
  private readonly balances = new Map<string, number>();
  private readonly startingBalance: number;
  private readonly transfers = new Map<string, { status: TransferStatus; at: number; amount: number; currency: string }>();

  constructor(
    startingBalance = 5_000_000_00, // ₦5,000,000
    private readonly settleMs = 5_000,
    private readonly accounts: Record<string, string> = DEMO_ACCOUNTS,
    private readonly clock: () => number = Date.now,
  ) {
    this.startingBalance = startingBalance;
  }

  async resolveAccount(bankCode: string, accountNumber: string) {
    return this.accounts[`${bankCode}:${accountNumber}`] ?? null;
  }

  async prepareRecipient(p: PayeeAccount) {
    return `DEMO_${p.bankCode}_${p.accountNumber}`;
  }

  private bal(currency: string) {
    return this.balances.get(currency) ?? this.startingBalance;
  }

  async getBalance(currency = "NGN") {
    return this.bal(currency);
  }

  /** Top up the demo balance (a pretend deposit). */
  deposit(amount: number, currency = "NGN") {
    this.balances.set(currency, this.bal(currency) + amount);
  }

  async transfer(req: TransferRequest): Promise<TransferResult> {
    const existing = this.transfers.get(req.reference);
    if (existing) return this.view(req.reference)!; // same reference twice: no second payout
    const cur = req.currency || "NGN";
    if (req.amount > this.bal(cur)) throw new TransferRejected("Insufficient demo balance");
    this.balances.set(cur, this.bal(cur) - req.amount);
    this.transfers.set(req.reference, { status: "pending", at: this.clock(), amount: req.amount, currency: cur });
    return this.view(req.reference)!;
  }

  private view(reference: string): TransferResult | null {
    const t = this.transfers.get(reference);
    if (!t) return null;
    if (t.status === "pending" && this.clock() - t.at >= this.settleMs) t.status = "success";
    return { status: t.status, providerStatus: `demo:${t.status}` };
  }

  async checkTransfer(reference: string) {
    return this.view(reference);
  }

  async parseWebhook() {
    return null; // the demo bank does not call back; payments are checked instead
  }
}
