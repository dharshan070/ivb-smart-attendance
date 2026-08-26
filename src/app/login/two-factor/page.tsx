import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/AuthShell";
import { TwoFactorForm } from "@/app/login/two-factor/TwoFactorForm";

export const metadata: Metadata = { title: "Authentication code · IVB Smart Attendance" };

export const dynamic = "force-dynamic";

export default function TwoFactorPage() {
  return (
    <AuthShell
      title="One more step"
      subtitle="This account can read every student's attendance, so it needs a second factor."
    >
      <Suspense fallback={<p className="text-body-md text-on-surface-variant">Loading…</p>}>
        <TwoFactorForm />
      </Suspense>
    </AuthShell>
  );
}
