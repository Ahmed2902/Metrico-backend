/**
 * How a request to Bosta is authenticated. The sync code only ever asks an auth for headers, so replacing
 * the API key with OAuth 2.0 (if Bosta ever offers it) means a new implementation of this interface
 * and a new connect step, with no change to shipments, matching, sync or analytics.
 *
 * API key: Bosta documents `Authorization: <key>` with no `Bearer` prefix (docs.bosta.co, "Get Your API Key").
 */
export interface BostaAuth {
  headers(): Record<string, string>;
}

export function apiKeyAuth(apiKey: string): BostaAuth {
  return { headers: () => ({ Authorization: apiKey }) };
}
