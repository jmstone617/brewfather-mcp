// Verify keys are present
const BF_USER = process.env.BREWFATHER_USER_ID || "";
const BF_KEY = process.env.BREWFATHER_API_KEY || "";

// Helper for Basic Auth header
export function getAuthHeaders() {
    const authString = Buffer.from(`${BF_USER}:${BF_KEY}`).toString("base64");
    return {
        Authorization: `Basic ${authString}`,
        "Content-Type": "application/json",
    };
}

// Error text for a failed BrewFather response, e.g. describeHttpError(res, "retrieving readings")
export function describeHttpError(response: Response, action: string) {
    if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After") ?? "not provided";
        return `Error ${action}: BrewFather rate limit reached (500 calls per hour). Retry-After: ${retryAfter}`;
    }
    return `Error ${action} (HTTP ${response.status})`;
}
