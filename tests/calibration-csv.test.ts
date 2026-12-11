import { describe, expect, it } from "vitest";

import { parseCalibrationCsv } from "@/lib/presence/calibration-csv";

const header = "sample_id,zone_id,location_label,captured_at,source,bssid,signal_dbm";
const zone = "11111111-1111-4111-8111-111111111111";
const at = "2026-12-06T12:00:00.000Z";

describe("parseCalibrationCsv", () => {
  it("groups two AP readings and supports quoted commas and escaped quotes", () => {
    const csv = `${header}\r\ns1,${zone},"Room A, ""North""",${at},manual,aa:bb:cc:dd:ee:01,-45\r\ns1,${zone},"Room A, ""North""",${at},manual,aa:bb:cc:dd:ee:02,-61`;
    const result = parseCalibrationCsv(csv);
    expect(result).toHaveLength(1);
    expect(result?.[0]?.location_label).toBe('Room A, "North"');
    expect(result?.[0]?.measurements).toHaveLength(2);
  });

  it("supports an embedded newline inside a quoted field", () => {
    const csv = `${header}\n s1,${zone},"Room\nA",${at},manual,aa:bb:cc:dd:ee:01,-45\n s1,${zone},"Room\nA",${at},manual,aa:bb:cc:dd:ee:02,-61`;
    expect(parseCalibrationCsv(csv)?.[0]?.location_label).toBe("Room\nA");
  });

  it("rejects inconsistent group metadata, duplicate APs and malformed quoting", () => {
    expect(parseCalibrationCsv(`${header}\ns1,${zone},A,${at},manual,aa:bb:cc:dd:ee:01,-45\ns1,${zone},B,${at},manual,aa:bb:cc:dd:ee:02,-61`)).toBeNull();
    expect(parseCalibrationCsv(`${header}\ns1,${zone},A,${at},manual,aa:bb:cc:dd:ee:01,-45\ns1,${zone},A,${at},manual,aa:bb:cc:dd:ee:01,-61`)).toBeNull();
    expect(parseCalibrationCsv(`${header}\ns1,${zone},"A,${at},manual,aa:bb:cc:dd:ee:01,-45`)).toBeNull();
  });
});
