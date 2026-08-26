import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const StudentBody = z.object({
  id: z.string().uuid().nullable().optional(),
  roll_number: z.string().trim().min(1).max(50),
  full_name: z.string().trim().min(1).max(200),
  department: z.string().trim().max(120).nullable().optional(),
  class_name: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().max(320).nullable().optional(),
  status: z.enum(["active", "inactive"]),
});

export const GET = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_STUDENTS);
  const url = new URL(request.url);

  const result = await rpc(serviceClient(), "ivb_list_students", {
    p_actor_id: staff.facultyId,
    p_search: url.searchParams.get("search"),
    p_limit: Number(url.searchParams.get("limit") ?? 100),
    p_offset: Number(url.searchParams.get("offset") ?? 0),
  });

  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", result.message ?? "Not available.");
  return json(result);
});

export const POST = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_STUDENTS);
  const body = await readBody(request, StudentBody);

  const result = await rpc(serviceClient(), "ivb_upsert_student", {
    p_actor_id: staff.facultyId,
    p_student_id: body.id ?? null,
    p_roll_number: body.roll_number,
    p_full_name: body.full_name,
    p_department: body.department ?? null,
    p_class_name: body.class_name ?? null,
    p_email: body.email ?? null,
    p_status: body.status,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : 400,
      result.error ?? "REFUSED",
      result.message ?? "That could not be saved.",
    );
  }

  return json({ status: "OK" as const, id: result.id });
});
