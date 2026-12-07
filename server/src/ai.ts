import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod/v4";

export const MODEL = process.env.COUNTERSIGN_MODEL ?? "claude-opus-5-5";

/** Thrown when Claude declines or returns nothing usable. */
export class AiUnavailable extends Error {}

/**
 * One structured call to Claude: the answer is parsed and validated against
 * `schema`. Server-side fallback is on, so a safety decline on the main model
 * is retried on Anthropic's recommended fallback inside the same call.
 */
export async function structured<S extends z.ZodType>(
  client: Anthropic,
  opts: { system: string; content: Anthropic.Beta.BetaContentBlockParam[]; schema: S; effort?: "low" | "medium" | "high"; maxTokens?: number },
): Promise<z.infer<S>> {
  const res = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: opts.maxTokens ?? 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: opts.system,
    output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(opts.schema) },
    messages: [{ role: "user", content: opts.content }],
  });
  if (res.stop_reason === "refusal") throw new AiUnavailable(`Claude declined (${res.stop_details?.category ?? "no category"})`);
  if (res.stop_reason === "max_tokens") throw new AiUnavailable("Claude's answer was cut off");
  if (!res.parsed_output) throw new AiUnavailable("Claude's answer did not match the expected shape");
  return res.parsed_output as z.infer<S>;
}
