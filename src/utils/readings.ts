import { z } from "zod";

const HOUR_MS = 3_600_000;
const SG_SMOOTHING_HOURS = 6; // averaging window for the SGs behind the 48h change and attenuation

// Shape returned by the readings endpoints. Only `time` is guaranteed.
export interface Reading {
    time: number; // Unix ms
    sg?: number | null;
    temp?: number | null; // Celsius
    type?: string | null;
    comment?: string | null;
    pressure?: number | null; // unit is undocumented
    ph?: number | null;
    battery?: number | null;
    rssi?: number | null;
    angle?: number | null;
    id?: string | null;
}

export interface FormattedReading {
    time: string;
    sg: number | null;
    temp_c: number | null;
    temp_f: number | null;
    averaged_readings?: number; // only on points averaged from several readings
    comment?: string;
    ph?: number;
    pressure_unspecified_unit?: number;
    battery?: number;
    rssi?: number;
    angle?: number;
}

export interface ReportOptions {
    sinceMs?: number | undefined;
    intervalHours: number;
    raw: boolean;
    measuredOg: number | null;
    nowMs: number;
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const toIso = (ms: number) => new Date(ms).toISOString();
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isManual = (reading: Reading) => reading.type?.toLowerCase() === "manual";

function temps(celsius: number | null | undefined) {
    return isNumber(celsius)
        ? { c: round(celsius, 2), f: round(celsius * 9 / 5 + 32, 2) }
        : { c: null, f: null };
}

function mean(values: unknown[]): number | null {
    const numbers = values.filter(isNumber);
    return numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null;
}

export function hoursBetween(fromMs: number, toMs: number) {
    return round((toMs - fromMs) / HOUR_MS, 1);
}

export function parseSince(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (z.iso.date().safeParse(value).success) return Date.parse(value as string);
    if (z.iso.datetime({ offset: true, local: true }).safeParse(value).success) {
        const text = value as string;
        // Without an offset, Date.parse would use this machine's timezone; use UTC instead
        return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`);
    }
    throw new Error("Invalid since: expected an ISO 8601 date or datetime, e.g. 2026-01-31 or 2026-01-31T08:00:00Z");
}

export function parseIntervalHours(value: unknown): number {
    if (value === undefined || value === null) return 6;
    if (!isNumber(value) || value <= 0) {
        throw new Error("Invalid interval_hours: expected a number greater than 0");
    }
    return value;
}

// Null or missing optional fields are left out to keep the output small
export function formatReading(reading: Reading, includeDeviceFields = false): FormattedReading {
    const temp = temps(reading.temp);
    return {
        time: toIso(reading.time),
        sg: reading.sg ?? null,
        temp_c: temp.c,
        temp_f: temp.f,
        ...(reading.comment && { comment: reading.comment }),
        ...(isNumber(reading.ph) && { ph: reading.ph }),
        ...(isNumber(reading.pressure) && { pressure_unspecified_unit: reading.pressure }),
        ...(includeDeviceFields && {
            ...(isNumber(reading.battery) && { battery: reading.battery }),
            ...(isNumber(reading.rssi) && { rssi: reading.rssi }),
            ...(isNumber(reading.angle) && { angle: reading.angle }),
        }),
    };
}

// One series per device. Manual readings are always their own series.
function groupByDevice(readings: Reading[]): Reading[][] {
    const typeOfId = new Map<string, string>();
    for (const r of readings) {
        if (r.id && r.type && !isManual(r) && !typeOfId.has(r.id)) typeOfId.set(r.id, r.type);
    }

    const groups = new Map<string, Reading[]>();
    for (const r of readings) {
        const type = r.type || (r.id && typeOfId.get(r.id)) || null;
        const key = isManual(r) ? "manual" : JSON.stringify([r.id || null, type]);
        const group = groups.get(key);
        if (group) group.push(r);
        else groups.set(key, [r]);
    }
    return [...groups.values()];
}

// `readings` must be one series, sorted by time
function downsample(readings: Reading[], intervalHours: number): FormattedReading[] {
    const kept: Reading[] = [];
    const buckets = new Map<number, Reading[]>();

    readings.forEach((r, i) => {
        if (i === 0 || i === readings.length - 1 || isManual(r)) {
            kept.push(r);
            return;
        }
        const bucket = Math.floor(r.time / (intervalHours * HOUR_MS));
        const members = buckets.get(bucket);
        if (members) members.push(r);
        else buckets.set(bucket, [r]);
    });

    const points = kept.map((r) => ({ ms: r.time, point: formatReading(r) }));
    for (const members of buckets.values()) {
        if (members.length === 1) {
            points.push({ ms: members[0]!.time, point: formatReading(members[0]!) });
            continue;
        }
        const ms = Math.round(mean(members.map((r) => r.time))!);
        const sg = mean(members.map((r) => r.sg));
        const temp = temps(mean(members.map((r) => r.temp)));
        points.push({
            ms,
            point: {
                time: toIso(ms),
                sg: sg === null ? null : round(sg, 4),
                temp_c: temp.c,
                temp_f: temp.f,
                averaged_readings: members.length,
            },
        });
    }
    return points.sort((a, b) => a.ms - b.ms).map((p) => p.point);
}

// `readings` must be one non-empty series, sorted by time
function summarize(readings: Reading[], measuredOg: number | null, nowMs: number) {
    const withSg = readings.filter((r): r is Reading & { sg: number } => isNumber(r.sg));
    const temperatures = readings.map((r) => r.temp).filter(isNumber);
    const latestTime = readings.at(-1)!.time;
    const firstSg = withSg[0];
    const latestSg = withSg.at(-1);
    const minTemp = temps(temperatures.length ? Math.min(...temperatures) : null);
    const maxTemp = temps(temperatures.length ? Math.max(...temperatures) : null);

    // Compare with the last SG recorded at least 48h before the latest reading. If the latest SG
    // is itself that old, there is nothing recent to compare.
    const cutoff = latestTime - 48 * HOUR_MS;
    const baseline = latestSg && latestSg.time > cutoff
        ? withSg.findLast((r) => r.time <= cutoff)
        : undefined;

    // Sensors jitter by about as much as a finished beer changes, so compare averages of the
    // hours leading up to each end. Manual readings are exact and are compared directly.
    const smooth = !isManual(readings[0]!);
    const sgAt = (end: Reading & { sg: number }) => smooth
        ? mean(withSg
            .filter((r) => r.time <= end.time && r.time > end.time - SG_SMOOTHING_HOURS * HOUR_MS)
            .map((r) => r.sg))!
        : end.sg;
    const attenuation = latestSg && isNumber(measuredOg) && measuredOg > 1
        ? round((measuredOg - sgAt(latestSg)) / (measuredOg - 1) * 100, 1)
        : null;

    return {
        reading_count: readings.length,
        first_reading: toIso(readings[0]!.time),
        latest_reading: toIso(latestTime),
        hours_since_last_reading: hoursBetween(latestTime, nowMs),
        first_sg: firstSg?.sg ?? null,
        latest_sg: latestSg?.sg ?? null,
        sg_change_48h: baseline ? round(sgAt(latestSg!) - sgAt(baseline), 4) : null,
        sg_change_48h_from: baseline ? toIso(baseline.time) : null,
        ...(baseline && smooth && {
            sg_change_48h_note: `Sensor jitter was smoothed: this compares ${SG_SMOOTHING_HOURS}-hour average SGs, not single readings.`,
        }),
        apparent_attenuation_pct: attenuation,
        ...(attenuation !== null && smooth && {
            apparent_attenuation_note: `Sensor jitter was smoothed: this uses the latest ${SG_SMOOTHING_HOURS}-hour average SG, not latest_sg.`,
        }),
        min_temp_c: minTemp.c,
        min_temp_f: minTemp.f,
        max_temp_c: maxTemp.c,
        max_temp_f: maxTemp.f,
    };
}

export function buildReadingsReport(readings: Reading[], options: ReportOptions) {
    const { sinceMs, intervalHours, raw, measuredOg, nowMs } = options;
    const selected = readings
        .filter((r) => sinceMs === undefined || r.time >= sinceMs)
        .sort((a, b) => a.time - b.time);

    return {
        reading_count: selected.length,
        series: groupByDevice(selected).map((group) => {
            const points = raw ? group.map((r) => formatReading(r, true)) : downsample(group, intervalHours);
            return {
                device_id: isManual(group[0]!) ? null : group[0]!.id || null,
                type: group.find((r) => r.type)?.type ?? null,
                summary: summarize(group, measuredOg, nowMs),
                ...(points.some((p) => p.averaged_readings) && {
                    readings_note: `Sensor jitter was smoothed: points with averaged_readings are ${intervalHours}-hour averages. The first and last points are single readings and may still show jitter. Use raw=true for every reading.`,
                }),
                readings: points,
            };
        }),
    };
}
