"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";

import { Button, Card, CardBody, CardHeader, Data, Field, FormError, Icon, Input, cx } from "@/components/ui";
import { DISPLAY_TIME_ZONE, formatDuration, localInputToInstant } from "@/lib/time";

/**
 * Create a guest lecture.
 *
 * The preview below is the point of this screen. A teacher setting 10:00–17:00 with a
 * 13:00–14:00 lunch at 75% should SEE that this means 360 countable minutes and 4h 30m of
 * required presence before they save it — not discover it at 17:00 when half the hall is
 * marked absent.
 *
 * The preview is arithmetic on two instants for display only. The figure a student is
 * graded on is always computed by countable_seconds() in the database; this never becomes
 * a stored number, and the register will not consult it.
 */
export function NewLectureForm({
  campusNetworkReady,
  faceReady,
  networkZones,
}: {
  campusNetworkReady: boolean;
  faceReady: boolean;
  networkZones: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: DISPLAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startLocal, setStartLocal] = useState(`${today}T10:00`);
  const [endLocal, setEndLocal] = useState(`${today}T17:00`);
  const [hasLunch, setHasLunch] = useState(true);
  const [lunchStartLocal, setLunchStartLocal] = useState(`${today}T13:00`);
  const [lunchEndLocal, setLunchEndLocal] = useState(`${today}T14:00`);
  const [threshold, setThreshold] = useState(75);
  const [requireNetwork, setRequireNetwork] = useState(false);
  const [requireFace, setRequireFace] = useState(false);
  const [attendanceSource, setAttendanceSource] = useState<"CLIENT" | "NETWORK">("CLIENT");
  const [presenceZoneId, setPresenceZoneId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const preview = useMemo(() => {
    try {
      const start = new Date(localInputToInstant(startLocal)).getTime();
      const end = new Date(localInputToInstant(endLocal)).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;

      let lunchSeconds = 0;
      if (hasLunch) {
        const lunchStart = new Date(localInputToInstant(lunchStartLocal)).getTime();
        const lunchEnd = new Date(localInputToInstant(lunchEndLocal)).getTime();
        if (lunchEnd <= lunchStart || lunchStart < start || lunchEnd > end) return null;
        lunchSeconds = (lunchEnd - lunchStart) / 1000;
      }

      const raw = (end - start) / 1000;
      const countable = raw - lunchSeconds;
      return {
        raw,
        lunchSeconds,
        countable,
        required: Math.ceil((countable * threshold) / 100),
      };
    } catch {
      return null;
    }
  }, [startLocal, endLocal, hasLunch, lunchStartLocal, lunchEndLocal, threshold]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch("/api/faculty/lectures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description: description || undefined,
          // Resolved against Asia/Kolkata, not the browser's zone: a laptop set to the
          // wrong region must not silently shift the lecture for the whole hall.
          start_at: localInputToInstant(startLocal),
          end_at: localInputToInstant(endLocal),
          lunch_start_at: hasLunch ? localInputToInstant(lunchStartLocal) : null,
          lunch_end_at: hasLunch ? localInputToInstant(lunchEndLocal) : null,
          attendance_threshold: threshold,
          require_network_verification: requireNetwork,
          require_face_verification: requireFace,
          attendance_source: attendanceSource,
          presence_zone_id: attendanceSource === "NETWORK" ? presenceZoneId : undefined,
        }),
      });
      const body = (await response.json()) as { status?: string; id?: string; message?: string };

      if (!response.ok || !body.id) {
        setError(body.message ?? "Could not create that lecture.");
        return;
      }
      router.replace(`/faculty/lectures/${body.id}`);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex max-w-3xl flex-col gap-lg" onSubmit={onSubmit} noValidate>
      <Card>
        <CardHeader><span className="text-body-md text-on-surface">Attendance source</span></CardHeader>
        <CardBody className="flex flex-col gap-md">
          <label className="flex items-start gap-sm text-body-md text-on-surface">
            <input type="radio" name="attendance_source" checked={attendanceSource === "CLIENT"} onChange={() => setAttendanceSource("CLIENT")} />
            <span>Student app check-ins (current mode)</span>
          </label>
          {networkZones.length > 0 && <>
            <label className="flex items-start gap-sm text-body-md text-on-surface">
              <input type="radio" name="attendance_source" checked={attendanceSource === "NETWORK"} onChange={() => setAttendanceSource("NETWORK")} />
              <span>Campus controller presence <span className="mt-xs block text-body-md text-on-surface-variant">Only active, mapped access points in the selected zone can start or continue attendance. Browser heartbeats do not count for this source.</span></span>
            </label>
            {attendanceSource === "NETWORK" && <Field label="Attendance zone" htmlFor="presence-zone">
              <select id="presence-zone" value={presenceZoneId} onChange={(event) => setPresenceZoneId(event.target.value)} className="h-12 w-full rounded-control border border-hairline bg-surface px-md text-on-surface" required>
                <option value="">Choose classroom or lecture hall</option>{networkZones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name}</option>)}
              </select>
            </Field>}
          </>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">The lecture</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-lg">
          <Field label="Title" htmlFor="title">
            <Input
              id="title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Building Scalable Systems with Go"
              maxLength={200}
              required
            />
          </Field>

          <Field label="Description" htmlFor="description" hint="Optional.">
            <Input
              id="description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={2000}
            />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">When</span>
          <span className="text-label-caps uppercase text-on-surface-variant">{DISPLAY_TIME_ZONE}</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-lg">
          <div className="grid gap-lg sm:grid-cols-2">
            <Field label="Starts" htmlFor="start">
              <Input
                id="start"
                type="datetime-local"
                value={startLocal}
                onChange={(event) => setStartLocal(event.target.value)}
                required
                className="font-mono tnum"
              />
            </Field>
            <Field label="Ends" htmlFor="end">
              <Input
                id="end"
                type="datetime-local"
                value={endLocal}
                onChange={(event) => setEndLocal(event.target.value)}
                required
                className="font-mono tnum"
              />
            </Field>
          </div>

          <label className="flex items-center gap-sm text-body-md text-on-surface">
            <input
              type="checkbox"
              checked={hasLunch}
              onChange={(event) => setHasLunch(event.target.checked)}
              className="h-4 w-4 accent-[var(--color-primary)]"
            />
            This lecture has a lunch break
          </label>

          {hasLunch && (
            <div className="grid gap-lg sm:grid-cols-2">
              <Field label="Lunch starts" htmlFor="lunch-start">
                <Input
                  id="lunch-start"
                  type="datetime-local"
                  value={lunchStartLocal}
                  onChange={(event) => setLunchStartLocal(event.target.value)}
                  required
                  className="font-mono tnum"
                />
              </Field>
              <Field label="Lunch ends" htmlFor="lunch-end">
                <Input
                  id="lunch-end"
                  type="datetime-local"
                  value={lunchEndLocal}
                  onChange={(event) => setLunchEndLocal(event.target.value)}
                  required
                  className="font-mono tnum"
                />
              </Field>
            </div>
          )}

          <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
            <Icon name="info" size={16} className="mt-0.5 shrink-0" />
            <span>
              Lunch is excluded from both sides of the sum. Students are not asked to punch out
              for it and are not penalised for being unverified during it.
            </span>
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Threshold</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-lg">
          <Field
            label="Attendance required"
            htmlFor="threshold"
            hint="The share of countable time a student must have verified to be marked present."
          >
            <div className="flex items-center gap-md">
              <input
                id="threshold"
                type="range"
                min={1}
                max={100}
                step={1}
                value={threshold}
                onChange={(event) => setThreshold(Number(event.target.value))}
                className="h-1 flex-1 accent-[var(--color-primary)]"
              />
              <Data className="w-16 text-right text-headline-sm text-on-surface">{threshold}%</Data>
            </div>
          </Field>

          {preview ? (
            <div className="flex flex-col gap-sm rounded-control border border-hairline bg-background p-md">
              <span className="text-label-caps uppercase text-on-surface-variant">What this means</span>
              <p className="text-body-md text-on-surface">
                <Data>{formatDuration(preview.raw)}</Data> scheduled
                {preview.lunchSeconds > 0 && (
                  <>
                    {" − "}
                    <Data>{formatDuration(preview.lunchSeconds)}</Data> lunch
                  </>
                )}
                {" = "}
                <Data className="text-primary">{formatDuration(preview.countable)}</Data> countable.
              </p>
              <p className="text-body-md text-on-surface">
                At {threshold}%, a student must earn{" "}
                <Data className="text-primary">{formatDuration(preview.required)}</Data> of verified
                presence.
              </p>
              <p className="text-body-md text-on-surface-variant">
                A late joiner is measured against the full countable total, so the time before they
                arrive is time they have lost.
              </p>
            </div>
          ) : (
            <p className="text-body-md text-status-paused">
              Check the times: the lecture must end after it starts, and lunch must sit inside it.
            </p>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Verification</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-md">
          <label
            className={cx(
              "flex items-start gap-sm text-body-md",
              campusNetworkReady ? "text-on-surface" : "cursor-not-allowed text-outline",
            )}
          >
            <input
              type="checkbox"
              checked={requireNetwork}
              disabled={!campusNetworkReady}
              onChange={(event) => setRequireNetwork(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
            />
            <span>
              Require the college network
              <span className="mt-xs block text-body-md text-on-surface-variant">
                Checks that each request reached us from a college address. It proves the network,
                not the person — everyone on campus shares one address, so a student here can pass
                it for a friend who is not. A browser cannot read which Wi-Fi a device is on.
              </span>
            </span>
          </label>

          {!campusNetworkReady && (
            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="lock" size={16} className="mt-0.5 shrink-0" />
              <span>
                No campus network range is switched on yet, so this cannot be required — it would
                stop every student from earning time. An administrator adds one under Campus network.
              </span>
            </p>
          )}

          <label
            className={cx(
              "flex items-start gap-sm text-body-md",
              faceReady ? "text-on-surface" : "cursor-not-allowed text-outline",
            )}
          >
            <input
              type="checkbox"
              checked={requireFace}
              disabled={!faceReady}
              onChange={(event) => setRequireFace(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
            />
            <span>
              Require a face check
              <span className="mt-xs block text-body-md text-on-surface-variant">
                Asked at join, on return after a break, and at leave — never on every heartbeat.
                It is the only check that establishes the person accruing time is the registered
                student. Students who have not registered a face cannot join, so give the class
                notice before you require it.
              </span>
              <span className="mt-xs block text-body-md text-status-paused">
                The liveness check compares two photographs taken a moment apart. That defeats a
                printed photo held to the lens. It does not defeat a video replay.
              </span>
            </span>
          </label>

          {!faceReady && (
            /* Rule 9: a check nothing can satisfy must not be offerable. Requiring it with no
               provider connected fails closed and stops the whole class earning time. */
            <p className="flex items-start gap-sm text-body-md text-status-paused">
              <Icon name="lock" size={16} className="mt-0.5 shrink-0" />
              <span>
                No face verification provider is connected, so this cannot be required — it would
                stop every student from earning time. An administrator connects one by setting
                IVB_FACE_PROVIDER.
              </span>
            </p>
          )}
        </CardBody>
      </Card>

      <FormError>{error}</FormError>

      <div className="flex gap-md">
        <Button type="submit" disabled={busy || title.trim() === "" || !preview}>
          {busy ? "Creating…" : "Create lecture"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
