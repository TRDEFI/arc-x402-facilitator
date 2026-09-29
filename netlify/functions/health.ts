import type { Context } from "@netlify/functions";
import { getFacilitator, json, NETWORK } from "./_facilitator";

export default async (_req: Request, _context: Context): Promise<Response> => {
  try {
    const { address } = getFacilitator();
    return json({ ok: true, network: NETWORK, address });
  } catch (error) {
    return json({ ok: false, error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
};

export const config = { path: "/health" };
