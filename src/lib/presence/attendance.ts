import "server-only";

import { keyedHash } from "@/lib/crypto";
import { hasActiveZonePresence, hasTrustedZonePresence } from "@/lib/presence/state";
import { classifyFingerprint, type WifiFingerprintSample, type WifiMeasurement } from "@/lib/presence/fingerprint";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

const PRESENCE_MAX_AGE_SECONDS = 120;

/** Reconcile a verified controller identity against network-sourced lectures only. */
export async function reconcileNetworkAttendance(
  studentId: string,
  identityHash: string,
  currentSource?: { ip: string | null; onCampus: boolean },
): Promise<void> {
  if (process.env.IVB_NETWORK_ATTENDANCE_ENABLED !== "true" || process.env.IVB_PRESENCE_INGEST_ENABLED !== "true") return;

  const client = serviceClient();
  const now = Date.now();
  const { data: student } = await client.from("students").select("id").eq("id", studentId).eq("status", "active").maybeSingle();
  if (!student) return;
  const { data: lectures, error: lectureError } = await client.from("guest_lectures")
    .select("id,presence_zone_id,status,start_at,end_at,stopped_at,lunch_start_at,lunch_end_at,require_face_verification,require_network_verification")
    .eq("attendance_source", "NETWORK")
    .in("status", ["ACTIVE", "LUNCH_BREAK"]);
  if (lectureError) throw new Error("Could not load network attendance lectures.");

  if (!lectures?.length) return;
  const zones = [...new Set(lectures.map((lecture) => lecture.presence_zone_id).filter((id): id is string => Boolean(id)))];
  if (!zones.length) return;
  const { data: eligibleZones, error: zoneError } = await client.from("campus_zones").select("id").in("id", zones).eq("attendance_eligible", true);
  if (zoneError) throw new Error("Could not load attendance-eligible zones.");
  const eligibleZoneIds = new Set((eligibleZones ?? []).map((zone) => zone.id));
  const { data: enabledControllers, error: controllerError } = await client.from("presence_controllers").select("id").eq("enabled", true);
  if (controllerError) throw new Error("Could not load enabled controllers.");
  const enabledControllerIds = new Set((enabledControllers ?? []).map((controller) => controller.id));
  const { data: accessPoints, error: apError } = await client.from("presence_access_points")
    .select("id,controller_id,zone_id,enabled,bssid")
    .eq("enabled", true)
    .in("zone_id", zones);
  if (apError) throw new Error("Could not load approved access points.");

  const activeAccessPoints = (accessPoints ?? []).map((ap) => ({
    id: ap.id,
    zone_id: ap.zone_id,
    bssid: ap.bssid,
    enabled: ap.enabled && Boolean(ap.controller_id && enabledControllerIds.has(ap.controller_id)),
  }));
  const apIds = activeAccessPoints.filter((ap) => ap.enabled).map((ap) => ap.id);
  const cutoff = new Date(now - PRESENCE_MAX_AGE_SECONDS * 1000).toISOString();
  const { data: observations, error: observationError } = apIds.length
    ? await client.from("presence_observations").select("access_point_id,event_type,observed_at,source_on_campus,rssi_dbm")
      .eq("identity_hash", identityHash).in("access_point_id", apIds).gte("observed_at", cutoff)
    : { data: [], error: null };
  if (observationError) throw new Error("Could not load recent controller observations.");

  // Only controller-to-controller calibration is comparable to controller RSSI.
  // Missing or ambiguous calibration fails closed and cannot start/count attendance.
  const { data: calibrationRows, error: calibrationError } = await client.from("wifi_fingerprint_samples")
    .select("zone_id,location_label,measurement_source,captured_at,measurements")
    .in("zone_id", zones).eq("measurement_source", "controller")
    .order("captured_at", { ascending: false }).limit(500);
  if (calibrationError) throw new Error("Could not load controller location calibration.");
  const calibrations: WifiFingerprintSample[] = (calibrationRows ?? []).flatMap((row) => {
    if (!Array.isArray(row.measurements)) return [];
    const measurements: WifiMeasurement[] = [];
    for (const value of row.measurements) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      if (typeof item.bssid !== "string" || typeof item.signal_dbm !== "number" || !Number.isInteger(item.signal_dbm) || item.signal_dbm < -120 || item.signal_dbm > 0) continue;
      measurements.push({ bssid: item.bssid, signalDbm: item.signal_dbm });
    }
    if (measurements.length < 2) return [];
    return [{ zoneId: row.zone_id, zoneLabel: row.zone_id, locationLabel: row.location_label,
      capturedAt: row.captured_at, source: "controller" as const, measurements }];
  });

  type RecentObservation = { access_point_id: string | null; event_type: string; observed_at: string; source_on_campus: boolean; rssi_dbm: number | null };
  const latestByAp = new Map<string, RecentObservation>();
  for (const item of observations ?? []) {
    if (!item.access_point_id) continue;
    const prior = latestByAp.get(item.access_point_id);
    if (!prior || Date.parse(item.observed_at) > Date.parse(prior.observed_at) ||
      (item.observed_at === prior.observed_at && item.event_type === "DISASSOCIATED")) latestByAp.set(item.access_point_id, item);
  }

  const requestIp = currentSource?.ip ?? null;
  const sourceOnCampus = currentSource?.onCampus;

  for (const lecture of lectures) {
    if (!lecture.presence_zone_id) continue;
    const effectiveEnd = Date.parse(lecture.stopped_at ?? lecture.end_at);
    if (now < Date.parse(lecture.start_at) || now >= effectiveEnd) continue;
    const inZone = hasActiveZonePresence({
      zoneId: lecture.presence_zone_id,
      observations: (observations ?? []).map((item) => ({
        access_point_id: item.access_point_id,
        event_type: item.event_type as "ASSOCIATED" | "STILL_ASSOCIATED" | "DISASSOCIATED",
        observed_at: item.observed_at,
      })),
      accessPoints: activeAccessPoints,
      now,
      maxAgeSeconds: PRESENCE_MAX_AGE_SECONDS,
    });
    const zoneApIds = new Set(activeAccessPoints.filter((ap) => ap.enabled && ap.zone_id === lecture.presence_zone_id).map((ap) => ap.id));
    const apById = new Map(activeAccessPoints.map((ap) => [ap.id, ap]));
    const measurements: WifiMeasurement[] = [];
    const measurementTimes: number[] = [];
    for (const [apId, item] of latestByAp) {
      const ap = apById.get(apId);
      const age = (now - Date.parse(item.observed_at)) / 1000;
      if (!zoneApIds.has(apId) || item.event_type === "DISASSOCIATED" || item.rssi_dbm === null || age < 0 || age > 90 || !ap) continue;
      if (typeof ap.bssid !== "string") continue;
      measurements.push({ bssid: ap.bssid, signalDbm: item.rssi_dbm });
      measurementTimes.push(Date.parse(item.observed_at));
    }
    const newestMeasurement = measurementTimes.length ? Math.max(...measurementTimes) : 0;
    const location = classifyFingerprint({
      observations: measurements,
      // Compare against all calibrated zones, then accept only a confident winner
      // matching this lecture. This detects equally plausible adjacent zones.
      samples: calibrations,
      observationCapturedAt: newestMeasurement ? new Date(newestMeasurement).toISOString() : undefined,
      now,
      minSharedAccessPoints: 2,
      minConfidence: 0.72,
    });
    const locationConfident = location.reason === "MATCHED" && location.zoneId === lecture.presence_zone_id;
    const trustedInZone = hasTrustedZonePresence({
      zoneId: lecture.presence_zone_id,
      observations: (observations ?? []).filter((item) => item.source_on_campus).map((item) => ({
        access_point_id: item.access_point_id,
        event_type: item.event_type as "ASSOCIATED" | "STILL_ASSOCIATED" | "DISASSOCIATED",
        observed_at: item.observed_at,
        source_on_campus: item.source_on_campus,
      })),
      accessPoints: activeAccessPoints,
      now,
      maxAgeSeconds: PRESENCE_MAX_AGE_SECONDS,
    });
    const campusNetworkPass = sourceOnCampus ?? trustedInZone;
    const verified = eligibleZoneIds.has(lecture.presence_zone_id) && inZone && locationConfident && (!lecture.require_network_verification || campusNetworkPass);

    const { data: session, error: sessionError } = await client.from("attendance_sessions")
      .select("id,is_final").eq("student_id", studentId).eq("guest_lecture_id", lecture.id).maybeSingle();
    if (sessionError) throw new Error("Could not load attendance state.");

    if (!session && verified) {
      if (lecture.require_face_verification) {
        const readiness = await rpc(client, "ivb_face_readiness", { p_student_id: studentId, p_lecture_id: lecture.id });
        if (!readiness.granted || !readiness.has_template || !readiness.check_valid) continue;
      }
      const result = await rpc(client, "ivb_punch_in", {
        p_student_id: studentId,
        p_lecture_id: lecture.id,
        p_verification_method: "NETWORK_CONTROLLER",
        p_client_ip_hash: requestIp ? keyedHash(requestIp) : null,
        p_device_fingerprint_hash: null,
      });
      if (!result.ok) continue;
    } else if (session && !session.is_final) {
      const { data: openInterval, error: intervalError } = await client.from("attendance_intervals")
        .select("id").eq("attendance_session_id", session.id).is("end_time", null).maybeSingle();
      if (intervalError) throw new Error("Could not load the current attendance interval.");

      let faceReady = true;
      if (verified && !openInterval && lecture.require_face_verification) {
        const readiness = await rpc(client, "ivb_face_readiness", { p_student_id: studentId, p_lecture_id: lecture.id });
        faceReady = readiness.granted && readiness.has_template && readiness.check_valid;
      }
      const shouldCount = verified && faceReady;
      await rpc(client, "ivb_heartbeat", {
        p_student_id: studentId,
        p_lecture_id: lecture.id,
        p_verification_status: shouldCount ? "PASS" : "FAIL",
        p_verification_method: "NETWORK_CONTROLLER",
        p_failure_reason: !verified
          ? (lecture.require_network_verification && !campusNetworkPass ? "NETWORK_NOT_CAMPUS" : (!locationConfident ? "NETWORK_LOCATION_UNCERTAIN" : "NETWORK_PRESENCE_LOST"))
          : (!faceReady ? "FACE_CHECK_REQUIRED" : null),
        p_client_ip_hash: requestIp ? keyedHash(requestIp) : null,
        p_device_fingerprint_hash: null,
        p_client_clock: null,
      });
    }
  }
}
