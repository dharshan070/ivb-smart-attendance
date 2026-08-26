import { requireStaff } from "@/lib/auth/context";
import { fail, json, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

export const POST = route(async (_request: Request, context: RouteContext<"/api/faculty/lectures/[id]/start">) => {
  const staff = await requireStaff();
  const { id } = await context.params;

  // Ownership is checked inside the function, in the same transaction as the write.
  const result = await rpc(serviceClient(), "ivb_start_lecture", {
    p_actor_id: staff.facultyId,
    p_lecture_id: id,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 409,
      result.error ?? "REFUSED",
      result.message ?? "Could not start that lecture.",
    );
  }

  return json({ status: "OK" as const });
});
