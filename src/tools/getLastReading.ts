import type { ToolHandler } from "../utils/types.js";
import { describeHttpError, getAuthHeaders } from "../utils/helpers.js";
import { formatReading, hoursBetween, type Reading } from "../utils/readings.js";

export const getLastReadingHandler: ToolHandler = {
    name: "get_last_reading",
    description: "Retrieves only the most recent fermentation reading (gravity, temperature, etc.) for a batch, plus its age in hours. Use this for current status, such as 'what is the gravity right now?' or 'is my Tilt still reporting?'. For trends, or to judge whether fermentation has finished, use get_batch_readings instead. If the user provides a batch number, use get_batches first to find the batch's _id.",
    inputSchema: {
        type: "object",
        properties: {
            batch_id: {
                type: "string",
                description: "The _id of the batch"
            }
        },
        required: ["batch_id"],
    },
    run: async (input: any) => {
        const args = input as { batch_id: string };

        try {
            const response = await fetch(
                `https://api.brewfather.app/v2/batches/${encodeURIComponent(args.batch_id)}/readings/last`,
                {
                    headers: getAuthHeaders(),
                }
            );

            // BrewFather returns 404 when the batch has no readings yet
            if (response.status === 404) {
                return {
                    content: [{ type: "text", text: "No readings for this batch." }],
                };
            }

            if (!response.ok) {
                return {
                    content: [{ type: "text", text: describeHttpError(response, "retrieving last reading") }],
                    isError: true,
                };
            }

            const reading = await response.json() as Reading;
            const data = {
                device_id: reading.id ?? null,
                type: reading.type ?? null,
                age_hours: hoursBetween(reading.time, Date.now()),
                ...formatReading(reading, true),
            };

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(data, null, 2),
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

export default getLastReadingHandler;
