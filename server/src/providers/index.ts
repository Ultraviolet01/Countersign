import { DemoProvider } from "./demo.ts";
import { FlutterwaveProvider } from "./flutterwave.ts";
import { PaystackProvider } from "./paystack.ts";
import type { Provider } from "./types.ts";

export type { Provider } from "./types.ts";

/** Pick the payout provider from the environment. Defaults to the demo bank. */
export function providerFromEnv(env = process.env): Provider {
  const which = (env.PAYOUT_PROVIDER ?? "demo").toLowerCase();
  switch (which) {
    case "paystack":
      if (!env.PAYSTACK_SECRET_KEY) throw new Error("Set PAYSTACK_SECRET_KEY");
      return new PaystackProvider(env.PAYSTACK_SECRET_KEY);
    case "flutterwave":
      if (!env.FLW_SECRET_KEY) throw new Error("Set FLW_SECRET_KEY");
      return new FlutterwaveProvider(env.FLW_SECRET_KEY, env.FLW_WEBHOOK_HASH ?? "", env.FLW_TEST_REFERENCE_SUFFIX ?? "");
    case "demo":
      return new DemoProvider(
        env.DEMO_STARTING_BALANCE_KOBO ? Number(env.DEMO_STARTING_BALANCE_KOBO) : undefined,
        env.DEMO_SETTLE_MS ? Number(env.DEMO_SETTLE_MS) : undefined,
      );
    default:
      throw new Error(`Unknown PAYOUT_PROVIDER "${which}" (use demo, paystack or flutterwave)`);
  }
}
