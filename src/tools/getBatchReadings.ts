import type { ToolHandler } from "../utils/types.js";
import { describeHttpError, getAuthHeaders } from "../utils/helpers.js";
import { buildReadingsReport, parseIntervalHours, parseSince, type Reading } from "../utils/readings.js";

// Never throws: readings are still useful without the OG
async function fetchMeasuredOg(batchUrl: string): Promise<{ measuredOg: number | null, error?: string }> {
    try {
        const response = await fetch(`${batchUrl}?include=measuredOg`, { headers: getAuthHeaders() });
        if (!response.ok) {
            return { measuredOg: null, error: describeHttpError(response, "retrieving measured OG") };
        }
        const batch = await response.json() as { measuredOg?: number | null };
        return { measuredOg: batch.measuredOg ?? null };
    }
    catch (error) {
        return { measuredOg: null, error: `Request failed: ${error}` };
    }
}

export const getBatchReadingsHandler: ToolHandler = {
    name: "get_batch_readings",
    description: "Retrieves the fermentation history for a batch: gravity and temperature over time for each device, with a summary (first and latest SG, SG change over the last 48 hours, apparent attenuation, temperature range). Use this for trends or to judge whether fermentation has finished; an sg_change_48h near zero at the expected attenuation suggests it has. Leave out 'since' for that question, because the summary only covers readings after it. By default, device readings are averaged into intervals to smooth out sensor jitter, and sg_change_48h and apparent attenuation use 6-hour average SGs; tell the user that jitter was smoothed when you report these. Manual readings are never averaged. For just the current gravity or temperature, use get_last_reading instead. If the user provides a batch number, use get_batches first to find the batch's _id.",
    inputSchema: {
        type: "object",
        properties: {
            batch_id: {
                type: "string",
                description: "The _id of the batch"
            },
            since: {
                type: "string",
                description: "Only include readings at or after this ISO 8601 date or datetime, e.g. 2026-01-31 or 2026-01-31T08:00:00-05:00. UTC is assumed when there is no offset."
            },
            interval_hours: {
                type: "number",
                exclusiveMinimum: 0,
                description: "Size of the averaging interval in hours (default 6). Ignored when raw is true."
            },
            raw: {
                type: "boolean",
                description: "Return every reading without averaging, including battery, rssi and angle when present (default false). Output can be very large, so combine it with since."
            }
        },
        required: ["batch_id"],
    },
    run: async (input: any) => {
        const args = input as {
            batch_id: string,
            since?: string,
            interval_hours?: number,
            raw?: boolean,
        };

        let sinceMs: number | undefined;
        let intervalHours: number;
        try {
            sinceMs = parseSince(args.since);
            intervalHours = parseIntervalHours(args.interval_hours);
        }
        catch (error) {
            return {
                content: [{ type: "text", text: (error as Error).message }],
                isError: true,
            };
        }

        try {
            const batchUrl = `https://api.brewfather.app/v2/batches/${encodeURIComponent(args.batch_id)}`;
            const [response, og] = await Promise.all([
                fetch(`${batchUrl}/readings`, { headers: getAuthHeaders() }),
                fetchMeasuredOg(batchUrl),
            ]);

            if (!response.ok) {
                return {
                    content: [{ type: "text", text: describeHttpError(response, "retrieving batch readings") }],
                    isError: true,
                };
            }

            const report = buildReadingsReport(await response.json() as Reading[], {
                sinceMs,
                intervalHours,
                raw: args.raw === true,
                measuredOg: og.measuredOg,
                nowMs: Date.now(),
            });
            const data = {
                measured_og: og.measuredOg,
                ...(og.error && { measured_og_error: og.error }),
                ...report,
            };

            // Compact JSON, unlike the other tools, because a reading history has many rows
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(data),
                    },
                ],
            }
        }
        catch (error) {
            return {
                content: [{ type: "text", text: `Request failed: ${error}` }],
                isError: true,
            }
        }
    }
};

export default getBatchReadingsHandler;
