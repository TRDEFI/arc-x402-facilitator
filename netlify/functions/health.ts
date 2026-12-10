import type { Context } from "@netlify/functions";
import { getFacilitator, json, NETWORK } from "./_facilitator";

/**
 * GET /health - liveness only: network + fee-payer address. Static, so it is
 * CDN-cached for 60s. Uptime monitors poll this endpoint constantly and each
 * uncached poll would spend one function invocation.
 */
export default async (_req: Request, _context: Context): Promise<Response> => {
  try {
    const { address } = getFacilitator();
    return json({ ok: true, network: NETWORK, address }, 200, 300);
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
};

export const config = { path: "/health" };
