import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/AuthShell";
import { SetSecretForm } from "@/app/login/set-secret/SetSecretForm";

export const metadata: Metadata = { title: "Set your PIN · IVB Smart Attendance" };

// Deliberately NOT force-dynamic. This page reads no cookie and no database — it is the
// same HTML for everyone, so it is prerendered and served from the CDN instead of booting
// a function. The proxy still runs on it and still redirects a signed-in visitor away;
// that check is middleware and does not need the page to be dynamic.

export default function SetSecretPage() {
  return (
    <AuthShell
      title="Choose a new one"
      subtitle="You are signing in for the first time, or your credential was reset. Pick something only you know."
    >
      <Suspense fallback={<p className="text-body-md text-on-surface-variant">Loading…</p>}>
        <SetSecretForm />
      </Suspense>
    </AuthShell>
  );
}
