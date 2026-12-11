export interface CalibrationCsvSample {
  zone_id: string;
  location_label: string;
  measurement_source: string;
  captured_at: string;
  measurements: Array<{ bssid: string; signal_dbm: number }>;
}

/** Strict RFC 4180-style reader for one AP reading per row, grouped by sample_id. */
export function parseCalibrationCsv(csv: string): CalibrationCsvSample[] | null {
  const records = readCsvRecords(csv.replace(/^\uFEFF/, ""));
  if (!records || records.length < 3 || records.length > 32_001) return null;
  const headers = records[0]!.map((value) => value.trim().toLowerCase());
  const required = ["sample_id", "zone_id", "location_label", "captured_at", "source", "bssid", "signal_dbm"];
  if (new Set(headers).size !== headers.length || required.some((header) => !headers.includes(header))) return null;
  const col = (name: string) => headers.indexOf(name);
  const groups = new Map<string, { base: Omit<CalibrationCsvSample, "measurements">; measurements: CalibrationCsvSample["measurements"]; bssids: Set<string> }>();

  for (const values of records.slice(1)) {
    if (values.every((value) => value.trim() === "")) continue;
    if (values.length !== headers.length) return null;
    const get = (name: string) => values[col(name)]!.trim();
    const id = get("sample_id");
    const zoneId = get("zone_id");
    const locationLabel = get("location_label");
    const capturedAt = get("captured_at");
    const source = get("source");
    const bssid = get("bssid").toLowerCase();
    const signal = Number(get("signal_dbm"));
    if (!id || !zoneId || !locationLabel || !capturedAt || !source || !Number.isInteger(signal)) return null;
    if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(bssid) || signal < -120 || signal > 0) return null;

    const existing = groups.get(id);
    if (existing) {
      if (existing.base.zone_id !== zoneId || existing.base.location_label !== locationLabel || existing.base.captured_at !== capturedAt || existing.base.measurement_source !== source || existing.bssids.has(bssid)) return null;
      if (existing.measurements.length >= 64) return null;
      existing.measurements.push({ bssid, signal_dbm: signal });
      existing.bssids.add(bssid);
    } else {
      groups.set(id, {
        base: { zone_id: zoneId, location_label: locationLabel, captured_at: capturedAt, measurement_source: source },
        measurements: [{ bssid, signal_dbm: signal }], bssids: new Set([bssid]),
      });
    }
    if (groups.size > 500) return null;
  }

  if ([...groups.values()].some((group) => group.measurements.length < 2)) return null;
  return [...groups.values()].map(({ base, measurements }) => ({ ...base, measurements }));
}

function readCsvRecords(input: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') { quoted = false; closedQuote = true; }
      else field += char;
      continue;
    }
    if (closedQuote && char !== "," && char !== "\r" && char !== "\n") return null;
    if (char === '"') {
      if (field.length > 0 || closedQuote) return null;
      quoted = true;
    } else if (char === ",") {
      row.push(field); field = ""; closedQuote = false;
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && input[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = []; field = ""; closedQuote = false;
    } else field += char;
  }
  if (quoted) return null;
  if (field.length || row.length || closedQuote) {
    row.push(field);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }
  return rows;
}
