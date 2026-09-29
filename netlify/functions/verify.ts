import type { Context } from "@netlify/functions";
import {
  getFacilitator,
  json,
  type PaymentPayload,
  type PaymentRequirements,
  type VerifyResponse,
} from "./_facilitator";

export default async (req: Request, _context: Context): Promise<Response> => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const { paymentPayload, paymentRequirements } = (await req.json()) as {
      paymentPayload: PaymentPayload;
      paymentRequirements: PaymentRequirements;
    };
    if (!paymentPayload || !paymentRequirements) {
      return json({ error: "Missing paymentPayload or paymentRequirements" }, 400);
    }
    const { facilitator } = getFacilitator();
    const response: VerifyResponse = await facilitator.verify(
      paymentPayload,
      paymentRequirements,
    );
    return json(response);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
};

export const config = { path: "/verify" };
