import type { Context } from "@netlify/functions";
import { getFacilitator, json } from "./_facilitator";

export default async (_req: Request, _context: Context): Promise<Response> => {
  try {
    const { facilitator } = getFacilitator();
    return json(facilitator.getSupported());
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
};

export const config = { path: "/supported" };
