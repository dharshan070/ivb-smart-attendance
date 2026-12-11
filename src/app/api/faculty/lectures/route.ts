import { z } from "zod";

import { requireStaff } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { isFaceEnabled } from "@/lib/verification/face/provider";

export const dynamic = "force-dynamic";

/**
 * Lecture boundaries arrive as ABSOLUTE INSTANTS, already resolved against Asia/Kolkata by
 * the form. Storing a wall-clock string here would reintroduce exactly the date and DST
 * ambiguity the schema exists to remove.
 */
const CreateLectureBody = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  start_at: z.string().datetime(),
  end_at: z.string().datetime(),
  lunch_start_at: z.string().datetime().nullable().optional(),
  lunch_end_at: z.string().datetime().nullable().optional(),
  attendance_threshold: z.number().gt(0).max(100),
  require_network_verification: z.boolean().optional(),
  require_face_verification: z.boolean().optional(),
  attendance_source: z.enum(["CLIENT", "NETWORK"]).default("CLIENT"),
  presence_zone_id: z.string().uuid().nullable().optional(),
  /** Only settable by someone who may manage other people's lectures. */
  faculty_id: z.string().uuid().optional(),
});

export const GET = route(async () => {
  const staff = await requireStaff();

  const result = await rpc(serviceClient(), "ivb_faculty_lectures", {
    p_actor_id: staff.facultyId,
  });

  return json(result);
});

export const POST = route(async (request: Request) => {
  const staff = await requireStaff();
  const body = await readBody(request, CreateLectureBody);

  if (body.attendance_source === "NETWORK") {
    if (process.env.IVB_NETWORK_ATTENDANCE_ENABLED !== "true" || process.env.IVB_PRESENCE_INGEST_ENABLED !== "true") {
      return fail(503, "NETWORK_ATTENDANCE_DISABLED", "Controller attendance is not enabled for this environment.");
    }
    if (!body.presence_zone_id) return fail(400, "PRESENCE_ZONE_REQUIRED", "Choose an approved classroom or lecture zone.");
    const client = serviceClient();
    const { data: zone } = await client.from("campus_zones").select("id,attendance_eligible").eq("id", body.presence_zone_id).maybeSingle();
    if (!zone?.attendance_eligible) return fail(400, "PRESENCE_ZONE_UNAVAILABLE", "That zone is not approved for attendance.");
    const { data: points } = await client.from("presence_access_points").select("controller_id").eq("zone_id", zone.id).eq("enabled", true);
    const controllerIds = [...new Set((points ?? []).map((point) => point.controller_id).filter((id): id is string => Boolean(id)))];
    const { data: controllers } = controllerIds.length
      ? await client.from("presence_controllers").select("id").in("id", controllerIds).eq("enabled", true)
      : { data: [] };
    if (!controllers?.length) return fail(400, "PRESENCE_ZONE_UNAVAILABLE", "That zone has no enabled controller access points.");
  }

  // A lecture belongs to the person creating it unless they hold MANAGE_ALL_LECTURES.
  // Note what this forbids: sending someone else's faculty_id to put a lecture in their
  // name. The capability is re-resolved on this request, so a revoked one fails here.
  const canAssignOthers =
    staff.baseRole === "admin" || staff.capabilities.includes(CAPABILITIES.MANAGE_ALL_LECTURES);

  const ownerId = body.faculty_id && canAssignOthers ? body.faculty_id : staff.facultyId;

  if (body.faculty_id && body.faculty_id !== staff.facultyId && !canAssignOthers) {
    return fail(403, "FORBIDDEN", "You can only create lectures in your own name.");
  }

  const hasLunch = Boolean(body.lunch_start_at && body.lunch_end_at);

  // Requiring the college network with no range configured would fail every student closed
  // — correct, but a miserable way to discover a misconfiguration. Refuse it up front.
  if (body.require_network_verification) {
    const { count } = await serviceClient()
      .from("allowed_networks")
      .select("id", { count: "exact", head: true })
      .eq("is_active", true);

    if ((count ?? 0) === 0) {
      return fail(
        400,
        "NO_CAMPUS_NETWORK",
        "No campus network range is switched on, so requiring it would stop every student from " +
          "earning time. Ask an administrator to add one first.",
      );
    }
  }

  // Same reasoning as the network guard: a lecture that requires a face check with no
  // provider connected fails every student closed. Correct, and a miserable way to find out.
  if (body.require_face_verification && !isFaceEnabled()) {
    return fail(
      400,
      "FACE_NOT_CONFIGURED",
      "Facial verification is not connected yet, so requiring it would stop every student from " +
        "earning time.",
    );
  }

  const { data, error } = await serviceClient()
    .from("guest_lectures")
    .insert({
      title: body.title,
      description: body.description ?? null,
      faculty_id: ownerId,
      start_at: body.start_at,
      end_at: body.end_at,
      lunch_start_at: hasLunch ? body.lunch_start_at! : null,
      lunch_end_at: hasLunch ? body.lunch_end_at! : null,
      attendance_threshold: body.attendance_threshold,
      require_network_verification: body.require_network_verification ?? false,
      require_face_verification: body.require_face_verification ?? false,
      attendance_source: body.attendance_source,
      presence_zone_id: body.attendance_source === "NETWORK" ? body.presence_zone_id! : null,
      status: "SCHEDULED",
    })
    .select("id")
    .single();

  if (error) {
    // The window and lunch-window CHECK constraints are the authority on what a valid
    // lecture is. Translate their refusal rather than leaking the constraint name.
    if (error.message.includes("guest_lectures_window")) {
      return fail(400, "BAD_WINDOW", "The lecture must end after it starts.");
    }
    if (error.message.includes("guest_lectures_lunch_window")) {
      return fail(400, "BAD_LUNCH", "Lunch must sit inside the lecture, and must end after it starts.");
    }
    throw error;
  }

  await serviceClient().from("audit_logs").insert({
    actor_type: "faculty",
    actor_id: staff.facultyId,
    action: "LECTURE_CREATED",
    entity_type: "guest_lecture",
    entity_id: data.id,
    after: { title: body.title, start_at: body.start_at, end_at: body.end_at, attendance_source: body.attendance_source, presence_zone_id: body.attendance_source === "NETWORK" ? body.presence_zone_id : null },
  });

  return json({ status: "OK" as const, id: data.id }, { status: 201 });
});
