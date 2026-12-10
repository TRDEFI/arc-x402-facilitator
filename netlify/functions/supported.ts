import type { Context } from "@netlify/functions";
import { getFacilitator, json } from "./_facilitator";

/**
 * GET /supported - the x402 capability list. Static per deployment (network,
 * scheme, fee-payer address), and polled nonstop by uptime probes, so the
 * answer is CDN-cached for 60s instead of paying one invocation per probe.
 */
export default async (_req: Request, _context: Context): Promise<Response> => {
  try {
    const { facilitator } = getFacilitator();
    return json(facilitator.getSupported(), 200, 300);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
};

export const config = { path: "/supported" };
