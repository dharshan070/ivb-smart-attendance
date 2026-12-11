import type { Metadata } from "next";

import { requireStudentPage } from "@/lib/auth/context";
import { WifiTrialDashboard } from "@/app/student/wifi-trial/WifiTrialDashboard";

export const metadata: Metadata = { title: "Wi-Fi fingerprint trial · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function WifiTrialPage() {
  await requireStudentPage();
  return <WifiTrialDashboard />;
}
