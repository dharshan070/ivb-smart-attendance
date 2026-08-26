import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/app/login/LoginForm";

export const metadata: Metadata = { title: "Sign in · IVB Smart Attendance" };

export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <AuthShell title="Sign in">
      <LoginForm />
    </AuthShell>
  );
}
