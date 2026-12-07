import type { Decision } from "./policy.ts";

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError(404, "not_found", `${what} not found`);
export const badRequest = (msg: string, extra?: Record<string, unknown>) => new AppError(400, "bad_request", msg, extra);
export const conflict = (code: string, msg: string) => new AppError(409, code, msg);

/** The rules said no. Carries the decision so callers can explain why. */
export class PolicyRefusal extends AppError {
  constructor(readonly decision: Decision) {
    super(409, decision.reason, decision.message, { outcome: decision.outcome });
  }
}

export const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === "23505";
