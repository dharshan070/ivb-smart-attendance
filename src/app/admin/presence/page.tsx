import type { Metadata } from "next";

import { requireCapabilityPage } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { PresenceBoard } from "@/app/admin/presence/PresenceBoard";
import { IdentityReview } from "@/app/admin/presence/IdentityReview";
import { TrialTesters } from "@/app/admin/presence/TrialTesters";

export const metadata: Metadata = { title: "Network presence · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function PresencePage() {
  await requireCapabilityPage(CAPABILITIES.MANAGE_NETWORKS);
  return <><PresenceBoard /><IdentityReview /><TrialTesters enabled={process.env.IVB_WIFI_FINGERPRINT_TRIAL_ENABLED === "true"} /></>;
}
