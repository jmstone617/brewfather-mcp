import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import getLastReadingHandler from "./getLastReading.js";
import getBatchReadingsHandler from "./getBatchReadings.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Replace the network only: routes are matched on the URL path's ending
function stub(routes: Record<string, () => Response>) {
    globalThis.fetch = (async (url: string) => {
        const path = new URL(url).pathname;
        const route = Object.keys(routes).find((r) => path.endsWith(r));
        if (!route) throw new Error(`unexpected request ${path}`);
        return routes[route]!();
    }) as typeof fetch;
}
const reading = { time: Date.now() - 2 * 3_600_000, sg: 1.01, temp: 20, type: "tilt", id: "GREEN" };

test("get_last_reading returns the reading and its age", async () => {
    stub({ "/b1/readings/last": () => Response.json(reading) });
    const result = await getLastReadingHandler.run({ batch_id: "b1" });
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.sg, 1.01);
    assert.equal(body.age_hours, 2);
});

test("get_last_reading treats 404 as no readings, not an error", async () => {
    stub({ "/readings/last": () => new Response("", { status: 404 }) });
    const result = await getLastReadingHandler.run({ batch_id: "b1" });
    assert.ok(!result.isError);
    assert.match(result.content[0].text, /no readings for this batch/i);
});

test("both tools surface Retry-After on 429", async () => {
    const limited = () => new Response("", { status: 429, headers: { "Retry-After": "120" } });
    stub({ "/readings/last": limited, "/readings": limited, "/b1": limited });
    for (const handler of [getLastReadingHandler, getBatchReadingsHandler]) {
        const result = await handler.run({ batch_id: "b1" });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /rate limit.*Retry-After: 120/i);
    }
});

test("get_batch_readings combines readings with measured OG", async () => {
    stub({ "/b1/readings": () => Response.json([reading]), "/b1": () => Response.json({ measuredOg: 1.05 }) });
    const body = JSON.parse((await getBatchReadingsHandler.run({ batch_id: "b1" })).content[0].text);
    assert.equal(body.measured_og, 1.05);
    assert.equal(body.series[0].summary.apparent_attenuation_pct, 80);
});

test("get_batch_readings still returns readings when the OG lookup fails", async () => {
    for (const batch of [() => new Response("", { status: 500 }), () => { throw new Error("network down"); }]) {
        stub({ "/b1/readings": () => Response.json([reading]), "/b1": batch });
        const result = await getBatchReadingsHandler.run({ batch_id: "b1" });
        assert.ok(!result.isError);
        const body = JSON.parse(result.content[0].text);
        assert.equal(body.reading_count, 1);
        assert.equal(body.measured_og, null);
        assert.ok(body.measured_og_error);
    }
});

test("get_batch_readings returns an empty result normally", async () => {
    stub({ "/b1/readings": () => Response.json([]), "/b1": () => Response.json({}) });
    const result = await getBatchReadingsHandler.run({ batch_id: "b1" });
    assert.ok(!result.isError);
    assert.deepEqual(JSON.parse(result.content[0].text).series, []);
});

test("get_batch_readings rejects bad arguments before calling the API", async () => {
    stub({});
    for (const args of [{ since: "yesterday" }, { interval_hours: 0 }]) {
        const result = await getBatchReadingsHandler.run({ batch_id: "b1", ...args });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /Invalid/);
    }
});
