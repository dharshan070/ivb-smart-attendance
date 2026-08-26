import "server-only";

import type { StudentContext } from "@/lib/auth/context";
import type { VerificationMethod, VerificationStatus } from "@/lib/status";

/**
 * The verification chain.
 *
 * An ordered list of checks with one interface, so Phase 6 (network) and Phase 7 (face)
 * slot in without the attendance engine being touched. All ENABLED checks must pass for
 * time to accrue.
 *
 * THE RULE THAT MATTERS: a check that is not implemented returns NOT_ENABLED and is
 * skipped. It must never return a synthetic PASS, and there is deliberately no
 * client-supplied field anywhere — no `wifiConnected`, no `faceVerified`, no override —
 * that could force one. The `context` below carries only values the SERVER established.
 */

/**
 * Why the chain is running.
 *
 * The face check runs at punch-in, resume and punch-out — NOT on every heartbeat. Asking a
 * student to hold their phone up every thirty seconds for seven hours is not verification,
 * it is a reason to give up and put the phone down. The occasion is derived server-side
 * (whether an interval is currently open), never taken from the request.
 */
export type VerificationOccasion = "PUNCH_IN" | "HEARTBEAT" | "RESUME" | "PUNCH_OUT";

export interface VerificationContext {
  student: StudentContext;
  lecture: {
    id: string;
    require_network_verification: boolean;
    require_face_verification: boolean;
  };
  /** Read from the trusted proxy header on the server. Never from a request body. */
  clientIp: string | null;
  occasion: VerificationOccasion;
}

export interface VerificationResult {
  method: VerificationMethod;
  status: VerificationStatus;
  /** A code from PAUSE_REASONS, so the UI can say what to do about it in plain words. */
  reason?: string;
  metadata?: Record<string, unknown>;
}

export interface VerificationModule {
  method: VerificationMethod;
  /** Whether this lecture asks for the check at all. */
  isRequired(context: VerificationContext): boolean;
  verify(context: VerificationContext): Promise<VerificationResult>;
}

export interface ChainOutcome {
  /** PASS only if every required, implemented check passed. */
  passed: boolean;
  /** The first failure's reason, for the student-facing message. */
  reason: string | null;
  results: VerificationResult[];
  /** Which methods actually established something, for the interval's audit column. */
  methodLabel: string;
}

/**
 * Run the chain in order. Order matters: SESSION establishes that there is a person and a
 * running lecture at all, and the later checks assume it.
 */
export async function runChain(
  modules: VerificationModule[],
  context: VerificationContext,
): Promise<ChainOutcome> {
  const results: VerificationResult[] = [];

  for (const check of modules) {
    if (!check.isRequired(context)) {
      results.push({ method: check.method, status: "NOT_ENABLED" });
      continue;
    }
    results.push(await check.verify(context));
  }

  const failure = results.find((result) => result.status === "FAIL");
  const passing = results.filter((result) => result.status === "PASS").map((result) => result.method);

  return {
    passed: failure === undefined,
    reason: failure?.reason ?? null,
    results,
    // Records what was actually established, e.g. "SESSION" or "SESSION+NETWORK".
    // Never a method that returned NOT_ENABLED.
    methodLabel: passing.length > 0 ? passing.join("+") : "NONE",
  };
}
