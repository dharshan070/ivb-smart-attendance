import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/AuthShell";
import { TwoFactorForm } from "@/app/login/two-factor/TwoFactorForm";

export const metadata: Metadata = { title: "Authentication code · IVB Smart Attendance" };

// Deliberately NOT force-dynamic. This page reads no cookie and no database — it is the
// same HTML for everyone, so it is prerendered and served from the CDN instead of booting
// a function. The proxy still runs on it and still redirects a signed-in visitor away;
// that check is middleware and does not need the page to be dynamic.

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
