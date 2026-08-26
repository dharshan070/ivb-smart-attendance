import { redirect } from "next/navigation";

import { currentSession } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

/**
 * The front door. It decides nothing itself — it asks the server who this is and forwards
 * them to the route the server named. A client-supplied destination is never honoured.
 */
export default async function RootPage() {
  const session = await currentSession();

  if (!session) redirect("/login");
  if (session.is_pending_2fa) redirect("/login/two-factor");

  redirect(session.landing_route);
}
