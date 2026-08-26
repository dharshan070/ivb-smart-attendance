import "server-only";

import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { isFaceEnabled, faceProviderName } from "@/lib/verification/face/provider";
import type { VerificationContext, VerificationModule, VerificationResult } from "@/lib/verification/chain";

/* ===========================================================================
   SESSION — Phase 3. Enabled by default.
   =========================================================================== */

/**
 * Establishes that there is a signed-in, active student behind this request.
 *
 * The lecture-window and lecture-status halves of this check are enforced inside the SQL
 * engine instead, where they are evaluated against Postgres's clock in the same
 * transaction that writes the interval. Duplicating them here would create two clocks and
 * a window for them to disagree.
 *
 * By the time this module runs, `context.student` came from requireStudent(), which
 * resolved an opaque cookie against the database. Reaching this point IS the check.
 */
export const sessionModule: VerificationModule = {
  method: "SESSION",
  isRequired: () => true,
  async verify(): Promise<VerificationResult> {
    return { method: "SESSION", status: "PASS" };
  },
};

/* ===========================================================================
   NETWORK — Phase 6.
   =========================================================================== */

/**
 * Checks that the request's source address falls inside an active campus CIDR.
 *
 * WHAT THIS PROVES, STATED PLAINLY
 * --------------------------------
 * A BROWSER CANNOT READ THE WI-FI SSID. Nothing in this codebase, its comments, or its UI
 * copy may imply otherwise. This proves the REQUEST arrived from an address the college
 * owns — and since every student on campus shares one public IP, it proves the NETWORK,
 * not the person. It is a coarse, necessary-but-not-sufficient gate. Establishing that the
 * person accruing time is the registered student is the FACE module's job.
 *
 * WHERE THE ADDRESS COMES FROM
 * ----------------------------
 * `context.clientIp` is read from the trusted proxy header on the SERVER, never from a
 * request body. In a deployment where an upstream proxy does not overwrite
 * X-Forwarded-For, that header is client-influenceable — which is a property of every
 * IP-based check ever built, and the reason this one is documented as a gate rather than
 * as proof. The parser refuses anything carrying a netmask, so the most a forged header
 * can claim is a different single address.
 *
 * There is deliberately NO field — here, in the request schema, or anywhere else — that a
 * client can set to make this pass.
 */
export const networkModule: VerificationModule = {
  method: "NETWORK",
  isRequired: (context: VerificationContext) => context.lecture.require_network_verification,

  async verify(context: VerificationContext): Promise<VerificationResult> {
    if (!context.clientIp) {
      // No address means nothing to check, and nothing to check means no pass.
      return { method: "NETWORK", status: "FAIL", reason: "NETWORK_NO_ADDRESS" };
    }

    const result = await rpc(serviceClient(), "ivb_ip_on_campus", { p_ip: context.clientIp });

    if (!result.configured) {
      // The lecture asks for network verification against an empty allowlist. Failing
      // closed is right — but the reason has to be specific, or faculty will spend the
      // afternoon telling students to reconnect to Wi-Fi that was never the problem.
      return { method: "NETWORK", status: "FAIL", reason: "NETWORK_NOT_CONFIGURED" };
    }

    if (!result.on_campus) {
      return { method: "NETWORK", status: "FAIL", reason: "NETWORK_NOT_CAMPUS" };
    }

    // The matched label is safe to surface; the address itself never leaves the server.
    return { method: "NETWORK", status: "PASS", metadata: { matched: result.matched } };
  },
};

/* ===========================================================================
   FACE — Phase 7. Fully wired; no vendor connected.
   =========================================================================== */

/**
 * Establishes that the person accruing time is the registered student — the one thing the
 * network check cannot do.
 *
 * WHAT THIS MODULE ACTUALLY CHECKS: that a successful, unexpired face check EXISTS for this
 * student and lecture. The capture and comparison happen in `/api/face/check`, which runs
 * the configured provider server-side and writes a row. So this is a fact about a row this
 * server wrote — never a boolean a browser sent.
 *
 * It runs at punch-in, resume and punch-out only. During a continuous interval the student
 * is not asked again.
 *
 * WHILE NO PROVIDER IS CONNECTED it returns FAIL, not NOT_ENABLED, for any lecture that
 * asked for it. That distinction is the whole point: NOT_ENABLED means "this lecture did
 * not ask", and is skipped; a lecture that DID ask and cannot be satisfied must fail closed.
 * Anything else would be a synthetic pass by omission.
 */
export const faceModule: VerificationModule = {
  method: "FACE",

  isRequired: (context: VerificationContext) =>
    context.lecture.require_face_verification && context.occasion !== "HEARTBEAT",

  async verify(context: VerificationContext): Promise<VerificationResult> {
    if (!isFaceEnabled()) {
      return { method: "FACE", status: "FAIL", reason: "FACE_NOT_CONFIGURED" };
    }

    const readiness = await rpc(serviceClient(), "ivb_face_readiness", {
      p_student_id: context.student.studentId,
      p_lecture_id: context.lecture.id,
    });

    // Consent first. A student who has withdrawn it has no usable template, and is owed a
    // message about consent rather than one about a failed match.
    if (!readiness.granted) {
      return { method: "FACE", status: "FAIL", reason: "FACE_NO_CONSENT" };
    }
    if (!readiness.has_template) {
      return { method: "FACE", status: "FAIL", reason: "FACE_NOT_REGISTERED" };
    }
    if (!readiness.check_valid) {
      // Not a failure of identity — just "we need to see you now". The UI turns this into
      // a camera prompt rather than an accusation.
      return { method: "FACE", status: "FAIL", reason: "FACE_CHECK_REQUIRED" };
    }

    return { method: "FACE", status: "PASS", metadata: { provider: faceProviderName() } };
  },
};

/** The chain, in order. */
export const VERIFICATION_CHAIN: VerificationModule[] = [sessionModule, networkModule, faceModule];
