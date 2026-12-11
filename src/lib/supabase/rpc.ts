import "server-only";

import type { ServiceClient } from "@/lib/supabase/service";

/**
 * Typed wrapper around the database functions this application calls.
 *
 * `database.types.ts` is regenerated from the live schema, but its RPC argument types are
 * structural and lose the discriminated shapes we actually return as `jsonb`. This map is
 * the contract: it names every function, its arguments, and the shape of its result, so
 * call sites are fully typed and the single unavoidable cast lives here rather than being
 * sprinkled through the routes.
 *
 * Every entry corresponds to a function created by a migration. If you add one there, add
 * it here — a function this file does not know about cannot be called by accident.
 */

export interface ResolvedProfileStudent {
  id: string;
  full_name: string;
  roll_number: string;
  class_name: string | null;
  department: string | null;
}

export interface ResolvedProfileFaculty {
  id: string;
  full_name: string;
  email: string;
  staff_code: string | null;
  department: string | null;
}

export type ResolvedSession =
  | {
      session_id: string;
      principal_type: "student";
      principal_id: string;
      is_pending_2fa: boolean;
      base_role: "student";
      capabilities: [];
      landing_route: "/student";
      server_time: string;
      profile: ResolvedProfileStudent;
    }
  | {
      session_id: string;
      principal_type: "faculty";
      principal_id: string;
      is_pending_2fa: boolean;
      base_role: "faculty" | "admin";
      capabilities: string[];
      landing_route: "/faculty" | "/admin";
      server_time: string;
      profile: ResolvedProfileFaculty;
    };

/**
 * What ivb_check_student_device decided.
 *
 * BLOCKED means no usable fingerprint reached the function, so nothing was bound — it
 * fails closed rather than binding an empty string, which would afterwards "match" every
 * other client that also sent nothing.
 */
export type DeviceDecision =
  | { decision: "ALLOW"; bound?: boolean }
  | { decision: "BLOCKED"; error: "NO_DEVICE_FINGERPRINT" }
  | {
      decision: "REBIND_REQUIRED";
      kind: "DEVICE_CHANGE" | "RELOGIN";
      request_id: string;
      policy: string;
    };

export interface CapabilityChangeResult {
  ok: boolean;
  changed?: boolean;
  enabled?: boolean;
  error?: string;
  message?: string;
}

export interface HeartbeatResult {
  ok: boolean;
  error?: string;
  message?: string;
  payload?: AttendancePayload;
}

export interface AttendancePayload {
  attendance_session_id: string;
  status: string;
  verified_seconds: number;
  countable_total_seconds: number;
  percentage: number;
  required_seconds: number;
  remaining_seconds: number;
  threshold_reached: boolean;
  result: "PRESENT" | "ABSENT" | null;
  is_final: boolean;
  server_time: string;
  interval_open: boolean;
  last_heartbeat_at: string | null;
  pause_reason: string | null;
  lecture: {
    id: string;
    title: string;
    faculty_name: string | null;
    start_at: string;
    end_at: string;
    effective_end: string;
    lunch_start_at: string | null;
    lunch_end_at: string | null;
    attendance_threshold: number;
    status: string;
  };
  intervals: Array<{ start_time: string; effective_end: string }>;
}

interface RpcMap extends AdminRpcMap {
  ivb_resolve_session: {
    args: { p_token_hash: string };
    returns: ResolvedSession | null;
  };
  ivb_create_session: {
    args: {
      p_principal_type: "student" | "faculty";
      p_principal_id: string;
      p_token_hash: string;
      p_is_pending_2fa: boolean;
      p_user_agent: string | null;
      p_ip_hash: string | null;
      p_ttl_minutes: number;
    };
    returns: string;
  };
  ivb_promote_session: {
    args: { p_token_hash: string; p_ttl_minutes: number };
    returns: boolean;
  };
  ivb_login_rate_limited: {
    args: { p_identifier_hash: string; p_ip_hash: string | null };
    returns: boolean;
  };
  ivb_check_student_device: {
    args: {
      p_student_id: string;
      p_fingerprint: string | null;
      p_user_agent: string | null;
    };
    returns: DeviceDecision;
  };
  ivb_set_capability: {
    args: {
      p_actor_id: string;
      p_faculty_id: string;
      p_capability_code: string;
      p_enabled: boolean;
    };
    returns: CapabilityChangeResult;
  };
  recompute_attendance_session: {
    args: { p_session_id: string };
    returns: null;
  };
  countable_seconds: {
    args: {
      p_start: string;
      p_end: string;
      p_lunch_start: string | null;
      p_lunch_end: string | null;
    };
    returns: number;
  };
  ivb_punch_in: {
    args: {
      p_student_id: string;
      p_lecture_id: string;
      p_verification_method: string;
      p_client_ip_hash: string | null;
      p_device_fingerprint_hash: string | null;
    };
    returns: HeartbeatResult;
  };
  ivb_heartbeat: {
    args: {
      p_student_id: string;
      p_lecture_id: string;
      p_verification_status: "PASS" | "FAIL";
      p_verification_method: string;
      p_failure_reason: string | null;
      p_client_ip_hash: string | null;
      p_device_fingerprint_hash: string | null;
      p_client_clock: string | null;
    };
    returns: HeartbeatResult;
  };
  ivb_punch_out: {
    args: { p_student_id: string; p_lecture_id: string };
    returns: HeartbeatResult;
  };
  ivb_attendance_status: {
    args: { p_student_id: string; p_lecture_id: string };
    returns: HeartbeatResult;
  };
  ivb_sweep_stale_intervals: {
    args: Record<string, never>;
    returns: { closed: number; finalised: number };
  };
  ivb_active_lecture: {
    args: { p_student_id: string };
    returns: { lecture: ActiveLecture | null };
  };
  ivb_student_history: {
    args: { p_student_id: string };
    returns: HistoryEntry[];
  };
  ivb_student_summary: {
    args: { p_student_id: string };
    returns: StudentSummary;
  };
  ivb_may_manage_lecture: {
    args: { p_actor_id: string; p_lecture_id: string };
    returns: boolean;
  };
  ivb_start_lecture: {
    args: { p_actor_id: string; p_lecture_id: string };
    returns: { ok: boolean; error?: string; message?: string };
  };
  ivb_stop_lecture: {
    args: { p_actor_id: string; p_lecture_id: string };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      stopped_at?: string;
      sessions_finalised?: number;
    };
  };
  ivb_lecture_register: {
    args: { p_actor_id: string; p_lecture_id: string };
    returns: LectureRegister;
  };
  ivb_faculty_lectures: {
    args: { p_actor_id: string };
    returns: { sees_all: boolean; lectures: FacultyLecture[] };
  };
  ivb_ip_on_campus: {
    args: { p_ip: string };
    returns: { configured: boolean; on_campus: boolean; matched: string | null };
  };
  ivb_presence_consume_ingest_limit: {
    args: { p_controller_id: string; p_window_minute: number; p_max_requests: number };
    returns: boolean;
  };
  ivb_list_settings: {
    args: { p_actor_id: string };
    returns: { ok: boolean; error?: string; message?: string; settings?: AppSetting[] };
  };
  ivb_set_setting: {
    args: { p_actor_id: string; p_key: string; p_value: unknown };
    returns: { ok: boolean; error?: string; message?: string };
  };
  ivb_get_setting: {
    args: { p_key: string };
    returns: unknown;
  };
  ivb_may_approve_rebind: {
    args: { p_actor_id: string };
    returns: boolean;
  };
  ivb_list_rebind_requests: {
    args: { p_actor_id: string; p_include_decided: boolean };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      requests?: RebindRequest[];
    };
  };
  ivb_decide_rebind: {
    args: {
      p_actor_id: string;
      p_request_id: string;
      p_approve: boolean;
      p_note: string | null;
    };
    returns: {
      ok: boolean;
      approved?: boolean;
      sessions_revoked?: number;
      error?: string;
      message?: string;
    };
  };
  ivb_upcoming_lectures: {
    args: { p_student_id: string };
    returns: { lectures: UpcomingLecture[] };
  };
  ivb_override_attendance: {
    args: {
      p_actor_id: string;
      p_lecture_id: string;
      p_student_id: string;
      p_result: "PRESENT" | "HALF_DAY" | "ABSENT";
      p_reason: string;
    };
    returns: { ok: boolean; id?: string; result?: string; error?: string; message?: string };
  };
  ivb_lecture_overrides: {
    args: { p_actor_id: string; p_lecture_id: string };
    returns: { ok: boolean; error?: string; overrides?: AttendanceOverride[] };
  };
  ivb_may_manage_networks: {
    args: { p_actor_id: string };
    returns: boolean;
  };
  ivb_list_networks: {
    args: { p_actor_id: string };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      any_active?: boolean;
      networks?: AllowedNetwork[];
      lectures_requiring?: number;
    };
  };
  ivb_create_network: {
    args: { p_actor_id: string; p_label: string; p_cidr: string };
    returns: { ok: boolean; id?: string; error?: string; message?: string };
  };
  ivb_set_network_active: {
    args: { p_actor_id: string; p_id: string; p_active: boolean };
    returns: { ok: boolean; is_active?: boolean; error?: string; message?: string };
  };
  ivb_face_readiness: {
    args: { p_student_id: string; p_lecture_id: string | null };
    returns: FaceReadiness;
  };
  ivb_face_consent_state: {
    args: { p_student_id: string };
    returns: Omit<FaceReadiness, "check_valid" | "ttl_seconds">;
  };
  ivb_record_face_consent: {
    args: { p_student_id: string; p_granted: boolean; p_policy_version: string };
    returns: { ok: boolean; granted?: boolean; templates_deactivated?: number; error?: string };
  };
  ivb_face_check_valid: {
    args: { p_student_id: string; p_lecture_id: string };
    returns: boolean;
  };
  ivb_record_face_check: {
    args: {
      p_student_id: string;
      p_lecture_id: string | null;
      p_occasion: "REGISTRATION" | "PUNCH_IN" | "RESUME" | "PUNCH_OUT";
      p_status: "PASS" | "FAIL" | "ERROR" | "NOT_ENABLED";
      p_provider: string;
      p_model_version: string;
      p_match_score: number | null;
      p_liveness_score: number | null;
      p_reason: string | null;
      p_metadata?: Record<string, unknown> | null;
    };
    returns: { ok: boolean; id: string; expires_at: string | null };
  };
}

export interface AdminRpcMap {
  ivb_list_students: {
    args: { p_actor_id: string; p_search: string | null; p_limit: number; p_offset: number };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      may_reset_pin?: boolean;
      total?: number;
      students?: StudentRow[];
    };
  };
  ivb_upsert_student: {
    args: {
      p_actor_id: string;
      p_student_id: string | null;
      p_roll_number: string;
      p_full_name: string;
      p_department: string | null;
      p_class_name: string | null;
      p_email: string | null;
      p_status: "active" | "inactive";
    };
    returns: { ok: boolean; id?: string; error?: string; message?: string };
  };
  ivb_reset_student_pin: {
    args: { p_actor_id: string; p_student_id: string; p_pin_hash: string };
    returns: { ok: boolean; error?: string; message?: string };
  };
  ivb_list_staff: {
    args: { p_actor_id: string };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      active_admins?: number;
      staff?: StaffAccountRow[];
    };
  };
  ivb_upsert_staff: {
    args: {
      p_actor_id: string;
      p_faculty_id: string | null;
      p_full_name: string;
      p_email: string;
      p_staff_code: string | null;
      p_department: string | null;
      p_base_role: "faculty" | "admin";
      p_status: "active" | "inactive";
    };
    returns: { ok: boolean; id?: string; error?: string; message?: string };
  };
  ivb_reset_staff_secret: {
    args: {
      p_actor_id: string;
      p_faculty_id: string;
      p_secret_hash: string;
      p_clear_2fa: boolean;
    };
    returns: { ok: boolean; error?: string; message?: string };
  };
  ivb_attendance_report: {
    args: {
      p_actor_id: string;
      p_from: string | null;
      p_to: string | null;
      p_class: string | null;
    };
    returns: AttendanceReport;
  };
  ivb_audit_log: {
    args: { p_actor_id: string; p_action: string | null; p_limit: number; p_offset: number };
    returns: {
      ok: boolean;
      error?: string;
      message?: string;
      total?: number;
      actions?: string[];
      entries?: AuditEntry[];
    };
  };
}

export interface StudentRow {
  id: string;
  roll_number: string;
  full_name: string;
  department: string | null;
  class_name: string | null;
  email: string | null;
  status: string;
  has_credential: boolean;
  must_reset: boolean;
  last_login_at: string | null;
}

export interface StaffAccountRow {
  id: string;
  full_name: string;
  email: string;
  staff_code: string | null;
  department: string | null;
  base_role: string;
  status: string;
  is_self: boolean;
  has_credential: boolean;
  must_reset: boolean;
  totp_enrolled: boolean;
  last_login_at: string | null;
  granted: string[];
}

export interface ReportLecture {
  id: string;
  title: string;
  faculty_name: string | null;
  start_at: string;
  end_at: string;
  status: string;
  stopped_early: boolean;
  attendance_threshold: number;
  countable_total_seconds: number;
  joined: number;
  present: number;
  absent: number;
  finalised: number;
}

export interface ReportStudent {
  student_id: string;
  roll_number: string;
  full_name: string;
  class_name: string | null;
  lectures: number;
  present: number;
  absent: number;
  verified_seconds: number;
  countable_seconds: number;
  percentage: number;
}

export interface AttendanceReport {
  ok: boolean;
  error?: string;
  message?: string;
  may_export?: boolean;
  classes?: string[];
  lectures?: ReportLecture[];
  students?: ReportStudent[];
  generated_at?: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  actor_type: string | null;
  actor_name: string;
  entity_type: string | null;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  occurred_at: string;
}

export interface FaceReadiness {
  granted: boolean;
  policy_version: string | null;
  recorded_at: string | null;
  has_template: boolean;
  check_valid: boolean;
  ttl_seconds: number;
}

/**
 * One student waiting to be let onto a different device.
 *
 * `user_agent` is what the student's browser said about itself. It is a hint for the staff
 * member standing with them — "Android · Chrome" rather than a hex string — and nothing
 * more: any browser can change it in two clicks. The fingerprint itself never leaves the
 * database.
 */
export interface RebindRequest {
  id: string;
  student_id: string;
  roll_number: string;
  full_name: string;
  class_name: string | null;
  kind: "DEVICE_CHANGE" | "RELOGIN";
  status: "PENDING" | "APPROVED" | "DENIED" | "CANCELLED";
  user_agent: string | null;
  reason: string | null;
  requested_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  /** Retired devices on this account. Repeated moves are the thing worth looking at. */
  previous_devices: number;
}

/**
 * One operational switch. `value` is jsonb, so its shape depends on the key — a string for
 * the re-login policy, a boolean for the mobile-only flag.
 */
export interface AppSetting {
  key: string;
  value: unknown;
  label: string;
  description: string;
  updated_at: string;
  /** The administrator's name, or null when it is still the seeded default. */
  updated_by: string | null;
}

/** A lecture a student can see coming. Read-only — seeing one is not joining one. */
export interface UpcomingLecture {
  id: string;
  title: string;
  description: string | null;
  faculty_name: string | null;
  start_at: string;
  end_at: string;
  lunch_start_at: string | null;
  lunch_end_at: string | null;
  status: string;
  attendance_threshold: number;
  require_face_verification: boolean;
  require_network_verification: boolean;
  countable_total_seconds: number;
  required_seconds: number;
  starts_in_seconds: number;
  joined: boolean;
}

/** One faculty mark, recorded alongside the measured attendance rather than instead of it. */
export interface AttendanceOverride {
  student_id: string;
  result: "PRESENT" | "HALF_DAY" | "ABSENT";
  reason: string;
  decided_at: string;
  decided_by: string;
  /** How many times this student has been marked by hand for this lecture. */
  revisions: number;
}

export interface AllowedNetwork {
  id: string;
  label: string;
  cidr: string;
  is_active: boolean;
  created_at: string;
  created_by: string | null;
}

export interface FacultyLecture {
  id: string;
  title: string;
  faculty_id: string | null;
  faculty_name: string | null;
  is_mine: boolean;
  start_at: string;
  end_at: string;
  stopped_at: string | null;
  status: string;
  attendance_threshold: number;
  countable_total_seconds: number;
  joined: number;
}

export interface RegisterRow {
  attendance_session_id: string;
  student_id: string;
  roll_number: string;
  full_name: string;
  class_name: string | null;
  status: string;
  verified_seconds: number;
  percentage: number;
  result: "PRESENT" | "ABSENT" | null;
  is_final: boolean;
  last_heartbeat_at: string | null;
  heartbeat_age_seconds: number | null;
  interval_open: boolean;
}

export interface LectureRegister {
  ok: boolean;
  error?: string;
  message?: string;
  lecture?: {
    id: string;
    title: string;
    description: string | null;
    faculty_name: string | null;
    faculty_id: string | null;
    start_at: string;
    end_at: string;
    effective_end: string;
    stopped_at: string | null;
    lunch_start_at: string | null;
    lunch_end_at: string | null;
    attendance_threshold: number;
    status: string;
    countable_total_seconds: number;
    required_seconds: number;
  };
  students?: RegisterRow[];
  summary?: {
    joined: number;
    present: number;
    absent: number;
    counting: number;
    paused: number;
  };
  server_time?: string;
}

export interface StudentSummary {
  lectures_completed: number;
  present: number;
  absent: number;
  verified_seconds: number;
  countable_seconds: number;
  overall_percentage: number;
  in_progress: number;
}

export interface ActiveLecture {
  id: string;
  title: string;
  description: string | null;
  faculty_name: string | null;
  start_at: string;
  end_at: string;
  effective_end: string;
  lunch_start_at: string | null;
  lunch_end_at: string | null;
  attendance_threshold: number;
  status: string;
  countable_total_seconds: number;
  required_seconds: number;
  require_network_verification: boolean;
  require_face_verification: boolean;
  attendance_source: "CLIENT" | "NETWORK";
  presence_zone_id: string | null;
  server_time: string;
}

export interface HistoryEntry {
  attendance_session_id: string;
  lecture_id: string;
  title: string;
  start_at: string;
  end_at: string;
  verified_seconds: number;
  countable_total_seconds: number;
  required_seconds: number;
  attendance_threshold: number;
  percentage: number;
  result: "PRESENT" | "ABSENT" | null;
  status: string;
  is_final: boolean;
}

export async function rpc<K extends keyof RpcMap>(
  client: ServiceClient,
  fn: K,
  args: RpcMap[K]["args"],
): Promise<RpcMap[K]["returns"]> {
  // Called AS A METHOD, deliberately.
  //
  // Pulling `client.rpc` into a local and invoking it detached loses `this`, and
  // supabase-js reaches for `this.rest` internally — so every call in the system failed
  // with "Cannot read properties of undefined (reading 'rest')". Cast the client, then
  // call through it; never lift the function off the object.
  const callable = client as unknown as {
    rpc: (
      name: string,
      params: unknown,
    ) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
  };

  const { data, error } = await callable.rpc(fn, args);

  if (error) {
    throw new Error(`RPC ${fn} failed: ${error.message}`);
  }

  return data as RpcMap[K]["returns"];
}
