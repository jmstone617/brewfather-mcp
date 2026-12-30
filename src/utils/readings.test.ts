import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReadingsReport, formatReading, parseIntervalHours, parseSince, type Reading } from "./readings.js";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 1); // on a 6h bucket boundary
const at = (hours: number, extra: Partial<Reading> = {}): Reading => ({
    time: T0 + hours * HOUR, sg: 1.05, temp: 20, type: "tilt", id: "GREEN", ...extra,
});
const report = (readings: Reading[], options = {}) =>
    buildReadingsReport(readings, { intervalHours: 6, raw: false, measuredOg: 1.05, nowMs: T0 + 100 * HOUR, ...options });
const only = (readings: Reading[], options = {}) => {
    const { series } = report(readings, options);
    assert.equal(series.length, 1);
    return series[0]!;
};

test("empty input gives an empty report", () => {
    assert.deepEqual(report([]), { reading_count: 0, series: [] });
});

test("unsorted input is sorted by time without mutating the input", () => {
    const input = [at(3, { sg: 1.01 }), at(1, { sg: 1.03 }), at(2, { sg: 1.02 })];
    const s = only(input, { raw: true });
    assert.deepEqual(s.readings.map((r) => r.sg), [1.03, 1.02, 1.01]);
    assert.equal(s.summary.first_sg, 1.03);
    assert.equal(s.summary.latest_sg, 1.01);
    assert.equal(input[0]!.sg, 1.01);
});

test("buckets average sg and temp, keeping the actual first and last readings", () => {
    const s = only([
        at(0, { sg: 1.06 }),
        at(1, { sg: 1.05, temp: 20 }), at(3, { sg: 1.04, temp: 22 }),
        at(7, { sg: 1.03 }), at(8, { sg: 1.02 }),
        at(9, { sg: 1.01 }),
    ]);
    assert.deepEqual(s.readings.map((r) => [r.time, r.sg, r.averaged_readings]), [
        ["2026-01-01T00:00:00.000Z", 1.06, undefined],
        ["2026-01-01T02:00:00.000Z", 1.045, 2],
        ["2026-01-01T07:30:00.000Z", 1.025, 2],
        ["2026-01-01T09:00:00.000Z", 1.01, undefined],
    ]);
    assert.equal(s.readings[1]!.temp_c, 21);
    assert.equal(s.readings[1]!.temp_f, 69.8);
});

test("null and missing values are ignored in averages, and all-null buckets stay null", () => {
    const { sg: _, ...missingSg } = at(3);
    const s = only([at(0), at(1, { sg: null }), at(2, { sg: 1.04, temp: null }), missingSg, at(7, { sg: null }), at(8, { sg: null }), at(20)]);
    assert.equal(s.readings[1]!.sg, 1.04);
    assert.equal(s.readings[1]!.temp_c, 20);
    assert.equal(s.readings[2]!.sg, null);
});

test("summary skips null sg at either end", () => {
    const { summary } = only([at(0, { sg: null }), at(1, { sg: 1.05 }), at(2, { sg: 1.04 }), at(3, { sg: null })]);
    assert.equal(summary.first_sg, 1.05);
    assert.equal(summary.latest_sg, 1.04);
});

test("two devices are never blended", () => {
    const { series } = report([at(1), at(1, { id: "RED", sg: 1.01 }), at(2), at(2, { id: "RED", sg: 1.01 })]);
    assert.deepEqual(series.map((s) => [s.device_id, s.summary.latest_sg]), [["GREEN", 1.05], ["RED", 1.01]]);
});

test("the same id on two device types is two series, but a missing type joins its id", () => {
    const { series } = report([at(0), at(1, { type: null }), at(2, { type: "iSpindel" })]);
    assert.deepEqual(series.map((s) => [s.type, s.summary.reading_count]), [["tilt", 2], ["iSpindel", 1]]);
});

test("readings with no id are grouped by type", () => {
    const { series } = report([at(0, { id: null }), at(1, { id: null, type: "iSpindel" }), at(2, { id: null })]);
    assert.deepEqual(series.map((s) => [s.device_id, s.type, s.summary.reading_count]), [[null, "tilt", 2], [null, "iSpindel", 1]]);
});

test("manual readings get their own series and are never averaged, even sharing a device id", () => {
    const manual = [1, 2, 3, 4].map((h) => at(h, { type: "manual", comment: h === 2 ? "dry hopped" : null }));
    const { series } = report([at(0), ...manual, at(5)]);
    const m = series.find((s) => s.type === "manual")!;
    assert.equal(m.readings.length, 4);
    assert.equal(m.readings[1]!.comment, "dry hopped");
    assert.ok(m.readings.every((r) => r.averaged_readings === undefined));
    assert.equal(series.find((s) => s.type === "tilt")!.summary.reading_count, 2);
});

test("comments have no effect on which device readings are averaged", () => {
    const plain = Array.from({ length: 200 }, (_, i) => at(i / 4));
    const commented = plain.map((r, i) => ({ ...r, comment: i === 100 ? "dry hop" : "Go" }));
    const times = (readings: Reading[]) => only(readings).readings.map((r) => [r.time, r.averaged_readings]);
    assert.deepEqual(times(commented), times(plain));
});

test("48h sg change uses the reading 48h before the latest", () => {
    const { summary } = only([at(0, { sg: 1.05 }), at(24, { sg: 1.03 }), at(48, { sg: 1.02 }), at(72, { sg: 1.012 })]);
    assert.equal(summary.sg_change_48h, -0.018);
    assert.equal(summary.sg_change_48h_from, "2026-01-02T00:00:00.000Z");
});

test("48h sg change compares 6h averages, so jitter in single readings cancels out", () => {
    // Flat at 1.010 with +/-0.002 jitter; the single readings 48h apart differ by 0.004
    const readings = Array.from({ length: 145 }, (_, i) => at(i / 2, { sg: i % 2 ? 1.008 : 1.012 }));
    readings[144]!.sg = 1.008;
    readings[143]!.sg = 1.012;
    const { summary } = only(readings);
    assert.equal(summary.sg_change_48h, 0);
    assert.match(summary.sg_change_48h_note!, /jitter.*smoothed.*6-hour/i);
});

test("48h sg change on manual readings is exact and has no smoothing note", () => {
    const manual = [0, 1, 50, 51].map((h, i) => at(h, { type: "manual", sg: [1.05, 1.04, 1.02, 1.01][i]! }));
    const { summary } = only(manual);
    assert.equal(summary.sg_change_48h, -0.03);
    assert.equal(summary.sg_change_48h_note, undefined);
});

test("a series says when its readings were averaged, and only then", () => {
    const readings = [at(0), at(1), at(2), at(3)];
    assert.match(only(readings).readings_note!, /jitter.*smoothed.*6-hour/i);
    assert.match(only(readings, { intervalHours: 12 }).readings_note!, /12-hour/);
    assert.equal(only(readings, { raw: true }).readings_note, undefined);
    assert.equal(only([at(0), at(1)]).readings_note, undefined);
});

test("48h sg change is null with less than 48h of data", () => {
    const { summary } = only([at(0), at(47.9, { sg: 1.02 })]);
    assert.equal(summary.sg_change_48h, null);
});

test("48h sg change is null when no sg was recorded in the last 48h", () => {
    const { summary } = only([at(0), at(1), at(60, { sg: null })]);
    assert.equal(summary.sg_change_48h, null);
});

test("summary uses full resolution data, not the averages", () => {
    const { summary } = only([at(0), at(1, { temp: 10 }), at(2, { temp: 30 }), at(3)]);
    assert.deepEqual(
        [summary.reading_count, summary.min_temp_c, summary.min_temp_f, summary.max_temp_c, summary.max_temp_f, summary.hours_since_last_reading],
        [4, 10, 50, 30, 86, 97],
    );
});

test("since is inclusive and applies to the summary and to raw output", () => {
    for (const raw of [true, false]) {
        const s = only([at(0, { sg: 1.06 }), at(5, { sg: 1.04 }), at(6, { sg: 1.03 })], { raw, sinceMs: T0 + 5 * HOUR });
        assert.equal(s.summary.reading_count, 2);
        assert.equal(s.summary.first_sg, 1.04);
        assert.equal(s.readings.length, 2);
    }
    assert.deepEqual(report([at(0)], { sinceMs: T0 + HOUR }), { reading_count: 0, series: [] });
});

test("apparent attenuation comes from measured OG and latest SG", () => {
    assert.equal(only([at(0), at(10, { sg: 1.01 })]).summary.apparent_attenuation_pct, 80);
    assert.equal(only([at(0)], { measuredOg: null }).summary.apparent_attenuation_pct, null);
    assert.equal(only([at(0)], { measuredOg: 1 }).summary.apparent_attenuation_pct, null);
    assert.equal(only([at(0, { sg: null })]).summary.apparent_attenuation_pct, null);
});

test("apparent attenuation uses the 6h average SG, leaving latest_sg as the actual reading", () => {
    const { summary } = only([at(0, { sg: 1.04 }), at(10, { sg: 1.008 }), at(11, { sg: 1.01 }), at(12, { sg: 1.012 })]);
    assert.equal(summary.apparent_attenuation_pct, 80);
    assert.equal(summary.latest_sg, 1.012);
    assert.match(summary.apparent_attenuation_note!, /jitter.*smoothed.*6-hour/i);
});

test("apparent attenuation on manual readings is exact and has no smoothing note", () => {
    const { summary } = only([at(0, { type: "manual", sg: 1.02 }), at(1, { type: "manual", sg: 1.01 })]);
    assert.equal(summary.apparent_attenuation_pct, 80);
    assert.equal(summary.apparent_attenuation_note, undefined);
});

test("raw keeps every reading with device fields; the default omits them", () => {
    const readings = [0, 1, 2, 3].map((h) => at(h, { battery: 4.1, rssi: -75, angle: 32 }));
    const raw = only(readings, { raw: true }).readings;
    assert.equal(raw.length, 4);
    assert.deepEqual([raw[1]!.battery, raw[1]!.rssi, raw[1]!.angle], [4.1, -75, 32]);
    assert.ok(only(readings).readings.every((r) => !("battery" in r)));
});

test("formatReading converts units, labels pressure and tolerates a bare reading", () => {
    const r = formatReading(at(0, { pressure: 12, ph: 4.4 }));
    assert.deepEqual([r.time, r.temp_c, r.temp_f, r.pressure_unspecified_unit, r.ph], ["2026-01-01T00:00:00.000Z", 20, 68, 12, 4.4]);
    assert.deepEqual(formatReading({ time: T0 }), { time: "2026-01-01T00:00:00.000Z", sg: null, temp_c: null, temp_f: null });
});

test("parseSince accepts ISO dates and datetimes, treating a missing offset as UTC", () => {
    assert.equal(parseSince(undefined), undefined);
    assert.equal(parseSince("2026-01-01"), T0);
    assert.equal(parseSince("2026-01-01T01:00:00"), T0 + HOUR);
    assert.equal(parseSince("2026-01-01T01:00:00Z"), T0 + HOUR);
    assert.equal(parseSince("2026-01-01T01:00:00-05:00"), T0 + 6 * HOUR);
});

test("parseSince rejects everything else", () => {
    for (const bad of ["yesterday", "", "2026-02-30", "2026-13-01", "01/02/2026", "2026", 1767225600000]) {
        assert.throws(() => parseSince(bad), /since/, String(bad));
    }
});

test("parseIntervalHours defaults to 6 and rejects nonpositive or non-numeric values", () => {
    assert.equal(parseIntervalHours(undefined), 6);
    assert.equal(parseIntervalHours(0.5), 0.5);
    for (const bad of [0, -1, NaN, Infinity, "6"]) assert.throws(() => parseIntervalHours(bad), /interval_hours/);
});
