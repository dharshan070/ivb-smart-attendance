import { z } from "zod";

import { requireAdmin } from "@/lib/auth/context";
import { isKnownSetting, isReloginPolicy, isWritableSetting, SETTING_KEYS } from "@/lib/auth/settings";
import { fail, json, readBody, route } from "@/lib/http";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";

export const dynamic = "force-dynamic";

const UpdateBody = z.object({
  key: z.string().trim().min(1).max(64),
  value: z.unknown(),
});

/**
 * Operational switches.
 *
 * ADMINISTRATOR ONLY, and deliberately not a delegable capability. These change the rules
 * for every student at once — the device queue at /admin/devices is the screen you hand to
 * the office; this is the one that decides how much work that queue gets. The SQL enforces
 * the same thing independently: ivb_list_settings and ivb_set_setting both check base_role
 * themselves and refuse a teacher regardless of what reached them.
 *
 * Every write lands an audit row, because a setting that quietly loosened a rule is
 * indistinguishable from a bug when somebody later asks why attendance looks wrong.
 */
export const GET = route(async () => {
  const admin = await requireAdmin();

  const result = await rpc(serviceClient(), "ivb_list_settings", { p_actor_id: admin.facultyId });
  if (!result.ok) return fail(403, result.error ?? "FORBIDDEN", result.message ?? "Not available.");

  return json({ status: "OK" as const, settings: result.settings ?? [] });
});

export const PATCH = route(async (request: Request) => {
  const admin = await requireAdmin();
  const body = await readBody(request, UpdateBody);

  if (!isKnownSetting(body.key)) {
    return fail(404, "NO_SUCH_SETTING", "There is no setting by that name.");
  }

  // A key whose enforcement does not exist is refused rather than written. Storing it would
  // leave the database claiming a rule that nothing applies, which is worse than saying no.
  if (!isWritableSetting(body.key)) {
    return fail(
      400,
      "NOT_ENABLED",
      "That setting cannot be changed yet — nothing reads it, so changing it would refuse nobody.",
    );
  }

  if (body.key === SETTING_KEYS.STUDENT_RELOGIN_POLICY && !isReloginPolicy(body.value)) {
    return fail(400, "BAD_VALUE", "Unknown policy.");
  }

  // jsonb will happily store the string "false", which is truthy everywhere that reads it.
  // Refuse anything that is not a real boolean rather than storing a switch that means the
  // opposite of what it says.
  if (body.key === SETTING_KEYS.STUDENT_MOBILE_ONLY && typeof body.value !== "boolean") {
    return fail(400, "BAD_VALUE", "That setting is on or off.");
  }

  const result = await rpc(serviceClient(), "ivb_set_setting", {
    p_actor_id: admin.facultyId,
    p_key: body.key,
    p_value: body.value,
  });

  if (!result.ok) {
    return fail(
      result.error === "FORBIDDEN" ? 403 : result.error === "NO_SUCH_SETTING" ? 404 : 400,
      result.error ?? "REFUSED",
      result.message ?? "That change was refused.",
    );
  }

  return json({ status: "OK" as const, key: body.key, value: body.value });
});
