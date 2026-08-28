import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/app/login/LoginForm";

export const metadata: Metadata = { title: "Sign in · IVB Smart Attendance" };

// Deliberately NOT force-dynamic. This page reads no cookie and no database — it is the
// same HTML for everyone, so it is prerendered and served from the CDN instead of booting
// a function. The proxy still runs on it and still redirects a signed-in visitor away;
// that check is middleware and does not need the page to be dynamic.

export default function LoginPage() {
  return (
    <AuthShell title="Sign in">
      <LoginForm />
    </AuthShell>
  );
}
