/** A payout provider: looks up account names, holds the balance, sends transfers. */

export type TransferStatus = "pending" | "success" | "failed" | "reversed";

export interface PayeeAccount {
  displayName: string;
  bankCode: string;
  accountNumber: string;
  resolvedName: string | null;
  recipientRef: string | null;
  currency?: string;
}

export interface TransferRequest {
  reference: string; // our idempotency key; the provider must refuse a repeat
  amount: number; // minor units of `currency`
  currency: string;
  payee: PayeeAccount;
  narration: string;
}

export interface TransferResult {
  status: TransferStatus;
  providerStatus: string;
}

export interface WebhookEvent {
  reference: string;
  status: TransferStatus;
  providerStatus: string;
}

/** Thrown when the provider definitely did not send money, so the bill can be freed. */
export class TransferRejected extends Error {}

export interface Provider {
  readonly name: string;
  /** The name the bank holds for this account, or null if the provider cannot say. */
  resolveAccount(bankCode: string, accountNumber: string): Promise<string | null>;
  /** Some providers need a recipient created once per payee. Returns its id, or null. */
  prepareRecipient(payee: PayeeAccount): Promise<string | null>;
  /** Minor units of `currency` available to pay out. */
  getBalance(currency?: string): Promise<number>;
  /**
   * Send money. Throws TransferRejected if nothing was sent; any other error
   * means the outcome is unknown and the payment stays pending until checked.
   */
  transfer(req: TransferRequest): Promise<TransferResult>;
  /** Current status of a transfer we sent, by our reference. */
  checkTransfer(reference: string): Promise<TransferResult | null>;
  /** Parse and authenticate a webhook. Returns null if it is not ours or not about a transfer. */
  parseWebhook(rawBody: string, headers: Headers): Promise<WebhookEvent | null>;
}
