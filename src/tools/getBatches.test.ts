import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import getBatchesHandler from "./getBatches.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function requestedParams(input: object) {
    let requested = "";
    globalThis.fetch = (async (url: string) => {
        requested = url;
        return Response.json([]);
    }) as typeof fetch;
    await getBatchesHandler.run(input);
    return Object.fromEntries(new URL(requested).searchParams);
}

test("get_batches sends start_after so the next page is returned", async () => {
    assert.deepEqual(await requestedParams({ limit: 5, start_after: "abc&1" }), {
        limit: "5", order_by: "brewDate", order_by_direction: "desc", start_after: "abc&1",
    });
});

test("get_batches omits start_after on the first page", async () => {
    assert.deepEqual(await requestedParams({}), { limit: "10", order_by: "brewDate", order_by_direction: "desc" });
});
