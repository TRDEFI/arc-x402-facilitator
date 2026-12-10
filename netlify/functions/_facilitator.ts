import type { Context } from "@netlify/functions";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { createWalletClient, defineChain, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Shared x402 facilitator for Arc (eip155:5042), built once per warm function.
 * Non-custodial: the facilitator only broadcasts the EIP-3009
 * transferWithAuthorization the payer signed; it never holds funds.
 */

const RPC_URL = process.env.ARC_RPC_URL || "https://rpc.mainnet.arc.io";
export const NETWORK = process.env.X402_NETWORK || "eip155:5042";

const arc = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});

let cached: x402Facilitator | null = null;

export function getFacilitator(): { facilitator: x402Facilitator; address: string } {
  if (cached) return { facilitator: cached, address: privateKeyToAccount(process.env.EVM_PRIVATE_KEY as `0x${string}`).address };

  const key = process.env.EVM_PRIVATE_KEY;
  if (!key) throw new Error("EVM_PRIVATE_KEY is not set");

  const evmAccount = privateKeyToAccount(key as `0x${string}`);
  const viemClient = createWalletClient({
    account: evmAccount,
    chain: arc,
    transport: http(RPC_URL),
  }).extend(publicActions);

  const evmSigner = toFacilitatorEvmSigner({
    getCode: (args: { address: `0x${string}` }) => viemClient.getCode(args),
    address: evmAccount.address,
    readContract: (args: {
      address: `0x${string}`;
      abi: readonly unknown[];
      functionName: string;
      args?: readonly unknown[];
    }) => viemClient.readContract({ ...args, args: args.args || [] }),
    verifyTypedData: (args: {
      address: `0x${string}`;
      domain: Record<string, unknown>;
      types: Record<string, unknown>;
      primaryType: string;
      message: Record<string, unknown>;
      signature: `0x${string}`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) => viemClient.verifyTypedData(args as any),
    writeContract: (args: {
      address: `0x${string}`;
      abi: readonly unknown[];
      functionName: string;
      args: readonly unknown[];
    }) => viemClient.writeContract({ ...args, args: args.args || [] }),
    sendTransaction: (args: { to: `0x${string}`; data: `0x${string}` }) =>
      viemClient.sendTransaction(args),
    waitForTransactionReceipt: (args: { hash: `0x${string}` }) =>
      viemClient.waitForTransactionReceipt(args),
  });

  const facilitator = new x402Facilitator();
  facilitator.register(
    NETWORK,
    new ExactEvmScheme(evmSigner, { eip6492AllowedFactories: [] }),
  );

  cached = facilitator;
  return { facilitator, address: evmAccount.address };
}

export function json(body: unknown, status = 200, cacheSeconds = 0): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
  };
  if (cacheSeconds > 0) {
    // /supported and /health answer the same thing on every call: the network
    // and the fee-payer address. Netlify bills one function invocation per
    // request, and uptime probes poll these two endpoints continuously, so an
    // uncached answer burns the free plan's invocation allowance for no reason.
    // Cache at the CDN and never reach the function on a hit.
    const cc = `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 5}`;
    headers["Cache-Control"] = cc;
    // `durable` is Netlify's own directive: it is what makes the edge actually
    // serve the stored copy instead of re-invoking the function on every call.
    headers["Netlify-CDN-Cache-Control"] = `${cc}, durable`;
  } else {
    // verify/settle carry payment state: never cached.
    headers["Cache-Control"] = "no-store";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse, Context };
