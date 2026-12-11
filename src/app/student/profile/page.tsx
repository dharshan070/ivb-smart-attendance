import type { Metadata } from "next";

import { Card, CardBody, CardHeader, Data, Icon } from "@/components/ui";
import { requireStudentPage } from "@/lib/auth/context";
import { serviceClient } from "@/lib/supabase/service";
import { rpc } from "@/lib/supabase/rpc";
import { DISPLAY_TIME_ZONE } from "@/lib/time";
import { faceProviderName, isFaceEnabled } from "@/lib/verification/face/provider";
import { FaceConsent } from "@/app/student/profile/FaceConsent";
import { NetworkIdentity } from "@/app/student/profile/NetworkIdentity";

export const metadata: Metadata = { title: "Profile · IVB Smart Attendance" };
export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const student = await requireStudentPage();
  const { profile } = student;

  const consent = await rpc(serviceClient(), "ivb_face_consent_state", {
    p_student_id: student.studentId,
  });

  return (
    <>
      <h1 className="text-headline-lg font-geist text-on-surface">Profile</h1>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Your record</span>
        </CardHeader>
        <CardBody className="p-0">
          <Row label="Name" value={profile.full_name} />
          <Row label="Roll number" value={profile.roll_number} mono />
          <Row label="Class" value={profile.class_name ?? "—"} />
          <Row label="Department" value={profile.department ?? "—"} />
          <Row label="Times shown in" value={DISPLAY_TIME_ZONE} mono />
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <span className="text-body-md text-on-surface">Signing in</span>
        </CardHeader>
        <CardBody className="flex flex-col gap-md">
          <p className="text-body-md text-on-surface-variant">
            You sign in with your roll number and a PIN. To change or reset it, ask the department
            office — a staff member with the right permission issues you a new one, and you choose
            your own the next time you sign in.
          </p>
          <p className="flex items-start gap-sm text-body-md text-on-surface-variant">
            <Icon name="info" size={16} className="mt-0.5 shrink-0" />
            <span>
              A PIN is short by design, so it is not the thing keeping your attendance honest. The
              server is: time counts only while it can confirm you are present.
            </span>
          </p>
        </CardBody>
      </Card>

      <FaceConsent
        initial={{
          granted: consent.granted,
          policy_version: consent.policy_version,
          recorded_at: consent.recorded_at,
          has_template: consent.has_template,
          face_enabled: isFaceEnabled(),
          provider: faceProviderName(),
        }}
      />
      <NetworkIdentity />
    </>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-md border-b border-hairline px-md py-sm last:border-b-0">
      <span className="text-label-caps uppercase text-on-surface-variant">{label}</span>
      {mono ? (
        <Data className="text-on-surface">{value}</Data>
      ) : (
        <span className="text-body-md text-on-surface">{value}</span>
      )}
    </div>
  );
}
