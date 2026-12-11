import { z } from "zod";

import { requireCapability } from "@/lib/auth/context";
import { CAPABILITIES } from "@/lib/auth/capabilities";
import { fail, json, readBody, route } from "@/lib/http";
import { parseCalibrationCsv } from "@/lib/presence/calibration-csv";
import { serviceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

const Controller = z.object({
  action: z.literal("controller"), name: z.string().trim().min(1).max(120),
  vendor: z.enum(["radius", "unifi", "omada", "meraki", "aruba", "mikrotik", "cisco", "other"]),
  mode: z.enum(["push", "poll"]), config: z.record(z.string(), z.json()).default({}),
});
const Zone = z.object({
  action: z.literal("zone"), name: z.string().trim().min(1).max(120),
  kind: z.enum(["classroom", "lecture_hall", "corridor", "cafeteria", "library", "parking", "entrance", "excluded", "other"]),
  floor_label: z.string().trim().max(80).nullable().optional(), attendance_eligible: z.boolean().default(false),
});
const UpdateZone = z.object({
  action: z.literal("update_zone"), id: z.string().uuid(), name: z.string().trim().min(1).max(120),
  kind: z.enum(["classroom", "lecture_hall", "corridor", "cafeteria", "library", "parking", "entrance", "excluded", "other"]),
  floor_label: z.string().trim().max(80).nullable(), attendance_eligible: z.boolean(),
});
const AccessPoint = z.object({
  action: z.literal("access_point"), controller_id: z.string().uuid(), zone_id: z.string().uuid().nullable().optional(),
  label: z.string().trim().min(1).max(120), bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
  ssid: z.string().trim().min(1).max(128),
});
const Sample = z.object({
  zone_id: z.string().uuid(), location_label: z.string().trim().min(1).max(160),
  measurement_source: z.enum(["manual", "phone", "controller"]), captured_at: z.string().datetime({ offset: true }),
  measurements: z.array(z.object({ bssid: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i), signal_dbm: z.number().int().min(-120).max(0), frequency_mhz: z.number().int().positive().optional(), channel: z.number().int().positive().optional() })).min(2).max(64),
  device_category: z.string().max(80).optional(), notes: z.string().max(1000).optional(),
});
const SetController = z.object({ action: z.literal("set_controller"), id: z.string().uuid(), enabled: z.boolean() });
const SetAccessPoint = z.object({ action: z.literal("set_access_point"), id: z.string().uuid(), enabled: z.boolean() });
const UpdateAccessPoint = z.object({ action: z.literal("update_access_point"), id: z.string().uuid(), zone_id: z.string().uuid().nullable(), label: z.string().trim().min(1).max(120) });
const Post = z.discriminatedUnion("action", [Controller, Zone, UpdateZone, AccessPoint, UpdateAccessPoint, SetController, SetAccessPoint, z.object({ action: z.literal("sample"), sample: Sample }), z.object({ action: z.literal("import_json"), samples: z.array(Sample).min(1).max(500) }), z.object({ action: z.literal("import_csv"), csv: z.string().min(1).max(1_000_000) })]);

export const GET = route(async () => {
  await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const client = serviceClient();
  const [controllers, zones, accessPoints, samples, health] = await Promise.all([
    client.from("presence_controllers").select("id,name,vendor,mode,enabled,created_at,updated_at").order("created_at", { ascending: false }),
    client.from("campus_zones").select("id,name,kind,floor_label,attendance_eligible,created_at").order("name"),
    client.from("presence_access_points").select("id,controller_id,zone_id,label,bssid,ssid,enabled,created_at").order("label"),
    client.from("wifi_fingerprint_samples").select("id,zone_id,location_label,measurement_source,captured_at,measurements,device_category,notes").order("captured_at", { ascending: false }).limit(500),
    client.from("presence_controller_health").select("controller_id,checked_at,healthy,detail_code").order("checked_at", { ascending: false }).limit(100),
  ]);
  const error = controllers.error ?? zones.error ?? accessPoints.error ?? samples.error ?? health.error;
  if (error) return fail(503, "PRESENCE_SCHEMA_UNAVAILABLE", "Presence tables are not installed. Apply the prepared migration in an approved environment first.");
  return json({ controllers: controllers.data, zones: zones.data, access_points: accessPoints.data, samples: samples.data, health: health.data, server_time: new Date().toISOString() });
});

export const POST = route(async (request: Request) => {
  const staff = await requireCapability(CAPABILITIES.MANAGE_NETWORKS);
  const body = await readBody(request, Post);
  const client = serviceClient();

  if (body.action === "controller") {
    // Credentials belong on the on-campus agent, never in this app's database/config API.
    const unsafe = Object.keys(body.config).some((key) => /secret|password|token|api.?key|credential/i.test(key));
    if (unsafe) return fail(400, "SECRET_NOT_ALLOWED", "Store controller credentials on the authorized campus agent, not in controller metadata.");
    const { data, error } = await client.from("presence_controllers").insert({ name: body.name, vendor: body.vendor, mode: body.mode, config: body.config, enabled: false }).select("id").single();
    if (error) return fail(400, "CONTROLLER_REFUSED", "Controller configuration could not be saved.");
    return json({ id: data.id, enabled: false }, { status: 201 });
  }
  if (body.action === "zone") {
    const { data, error } = await client.from("campus_zones").insert({ name: body.name, kind: body.kind, floor_label: body.floor_label ?? null, attendance_eligible: body.attendance_eligible }).select("id").single();
    if (error) return fail(400, "ZONE_REFUSED", "Zone could not be saved.");
    return json({ id: data.id }, { status: 201 });
  }
  if (body.action === "update_zone") {
    const { data, error } = await client.from("campus_zones").update({ name: body.name, kind: body.kind, floor_label: body.floor_label, attendance_eligible: body.attendance_eligible }).eq("id", body.id).select("id").maybeSingle();
    if (error) return fail(409, "ZONE_UPDATE_REFUSED", "Zone settings could not be saved. Check for a duplicate name and floor.");
    if (!data) return fail(404, "ZONE_NOT_FOUND", "Zone was not found.");
    return json({ id: data.id });
  }
  if (body.action === "access_point") {
    const { data, error } = await client.from("presence_access_points").insert({ controller_id: body.controller_id, zone_id: body.zone_id ?? null, label: body.label, bssid: body.bssid.toLowerCase(), ssid: body.ssid, enabled: false }).select("id").single();
    if (error) return fail(400, "ACCESS_POINT_REFUSED", "Access point could not be saved.");
    return json({ id: data.id, enabled: false }, { status: 201 });
  }
  if (body.action === "update_access_point") {
    const { data: accessPoint } = await client.from("presence_access_points").select("id,enabled").eq("id", body.id).maybeSingle();
    if (!accessPoint) return fail(404, "ACCESS_POINT_NOT_FOUND", "Access point was not found.");
    if (accessPoint.enabled) return fail(409, "ACCESS_POINT_MUST_BE_DISABLED", "Disable the access point before changing its zone mapping.");
    const { data, error } = await client.from("presence_access_points").update({ zone_id: body.zone_id, label: body.label }).eq("id", body.id).select("id").maybeSingle();
    if (error || !data) return fail(400, "ACCESS_POINT_UPDATE_REFUSED", "Access point mapping could not be saved.");
    return json({ id: data.id });
  }
  if (body.action === "set_controller") {
    const { data, error } = await client.from("presence_controllers").update({ enabled: body.enabled, updated_at: new Date().toISOString() }).eq("id", body.id).select("id,enabled").maybeSingle();
    if (error || !data) return fail(404, "CONTROLLER_NOT_FOUND", "Controller status could not be changed.");
    return json({ id: data.id, enabled: data.enabled });
  }
  if (body.action === "set_access_point") {
    const { data: accessPoint } = await client.from("presence_access_points").select("id,controller_id").eq("id", body.id).maybeSingle();
    if (!accessPoint) return fail(404, "ACCESS_POINT_NOT_FOUND", "Access point was not found.");
    if (body.enabled) {
      const { data: controller } = accessPoint.controller_id
        ? await client.from("presence_controllers").select("enabled").eq("id", accessPoint.controller_id).maybeSingle()
        : { data: null };
      if (!controller?.enabled) return fail(409, "CONTROLLER_DISABLED", "Enable the controller before enabling its access point.");
    }
    const { data, error } = await client.from("presence_access_points").update({ enabled: body.enabled }).eq("id", body.id).select("id,enabled").maybeSingle();
    if (error || !data) return fail(404, "ACCESS_POINT_NOT_FOUND", "Access point status could not be changed.");
    return json({ id: data.id, enabled: data.enabled });
  }

  const samples = body.action === "sample" ? [body.sample] : body.action === "import_json" ? body.samples : parseCalibrationCsv(body.csv);
  if (!samples) return fail(400, "INVALID_CSV", "CSV headers or values are invalid.");
  const checked = z.array(Sample).safeParse(samples.map((s) => ({ action: "sample", sample: s })).map((x) => x.sample));
  if (!checked.success) return fail(400, "INVALID_SAMPLE", "A calibration sample is invalid.");
  const rows = checked.data.map((sample) => ({ ...sample, created_by: staff.facultyId }));
  const { error } = await client.from("wifi_fingerprint_samples").insert(rows);
  if (error) return fail(400, "IMPORT_REFUSED", "Calibration data could not be imported.");
  return json({ imported: rows.length, classification_enabled: false }, { status: 201 });
});

