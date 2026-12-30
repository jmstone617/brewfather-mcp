import type { ToolHandler } from "../utils/types.js";
import { getAuthHeaders } from "../utils/helpers.js";

export const getBatchesHandler: ToolHandler = {
    name: "get_batches",
    description: "Retrieves a list of the most recent batches from BrewFather. If you don't find the batch summary details you are looking for, keep looking by passing to start_after the _id of the last batch returned until you find it or run out of results.",
    inputSchema: {
        type: "object",
        properties: {
            limit: {
                type: "number",
                description: "Number of recent batches to retrieve (default 10, max 50)",
            },
            start_after: { 
                type: "string", 
                description: "The _id of the last item in the previous request to get the next page of results." 
            }
        },
        required: [],
    },
    run: async (input: any) => {
        const args = input as { 
            limit?: number,
            start_after?: string,
        };
        const limit = args.limit ? args.limit : 10;
        const startAfter = args.start_after;

        try {
            const params = new URLSearchParams({
                limit: String(limit),
                order_by_direction: "desc",
                order_by: "brewDate",
            });
            if (startAfter) params.set("start_after", startAfter);
            const response = await fetch(
                `https://api.brewfather.app/v2/batches?${params.toString()}`,
                {
                    headers: getAuthHeaders(),
                }
            );

            if (!response.ok) {
                return {
                    content: [{type: "text", text: "Error retrieving batches"}],
                    isError: true,
                };
            }

            const data = await response.json();

            // We return the raw JSON so the LLM can analyze it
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
                content:[{ type: "text", text: `Request failed: ${error}` }],
                isError: true,
            }
        }
    }
};

export default getBatchesHandler;