import { publicDueItem } from "../api.ts";
import type { Countersign } from "../service.ts";
import { runRound, type AgentApi } from "./loop.ts";

/**
 * The same four calls the agent's HTTP key allows, made in-process for one company. It goes through
 * the same service methods (and the same rules, in the same transaction) as the HTTP agent; there is
 * no extra power here, and no key to leak.
 */
export function inProcessAgentApi(cs: Countersign, companyId: string, tokenId: string): AgentApi {
  return {
    me: async () => {
      const c = await cs.company(companyId);
      return { company: { id: c.id, name: c.name, paused: c.paused } };
    },
    due: async (days) => (await cs.due(companyId, days)).map(publicDueItem) as never,
    pay: (billId, period, note) => cs.agentPay(companyId, tokenId, billId, period, note),
    propose: (billId, period, note) => cs.agentPropose(companyId, tokenId, billId, period, note),
  };
}

/** One round for every company that chose the hosted agent. One company failing never stops the rest. */
export async function runHostedRounds(cs: Countersign, log: (l: string) => void = console.log) {
  for (const { companyId, tokenId } of await cs.hostedAgents()) {
    try {
      await cs.touchAgentToken(tokenId);
      const r = await runRound(inProcessAgentApi(cs, companyId, tokenId), { reviewer: null, log });
      if (r.paid.length || r.proposed.length || r.errors.length) log(`hosted agent ${companyId}: ${r.paid.length} paid, ${r.proposed.length} for the owner, ${r.errors.length} errors`);
    } catch (e) {
      log(`hosted agent ${companyId} failed: ${(e as Error).message}`);
    }
  }
}
