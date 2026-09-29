/**
 * TRDEFI Arc x402 Facilitator
 *
 * Verifies and settles x402 `exact` (EIP-3009) payments on Arc (eip155:5042).
 * Arc's native token is USDC, so gas is paid in USDC and the facilitator needs no
 * other native token. Non-custodial: the facilitator only broadcasts the
 * `transferWithAuthorization` the payer already signed; it never holds funds and
 * cannot change the amount or destination.
 *
 * Endpoints: POST /verify, POST /settle, GET /supported (+ GET /health).
 *
 * Env:
 *   EVM_PRIVATE_KEY   dedicated Arc relayer key (funded with a little USDC for gas)
 *   ARC_RPC_URL       optional, defaults to https://rpc.mainnet.arc.io
 *   X402_NETWORK      optional, defaults to eip155:5042
 *   PORT              optional, defaults to 4022
 */

import { x402Facilitator } from "@x402/core/facilitator";
import {
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import dotenv from "dotenv";
import express from "express";
import { createWalletClient, defineChain, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";

dotenv.config();

const PORT = process.env.PORT || "4022";
const RPC_URL = process.env.ARC_RPC_URL || "https://rpc.mainnet.arc.io";
const NETWORK = process.env.X402_NETWORK || "eip155:5042";

if (!process.env.EVM_PRIVATE_KEY) {
  console.error("EVM_PRIVATE_KEY environment variable is required");
  process.exit(1);
}

// Arc mainnet (chain id 5042). Native currency is USDC (18 decimals).
const arc = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});

const evmAccount = privateKeyToAccount(
  process.env.EVM_PRIVATE_KEY as `0x${string}`,
);
console.info(`Facilitator account: ${evmAccount.address}`);
console.info(`Network: ${NETWORK} | RPC: ${RPC_URL}`);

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
  new ExactEvmScheme(evmSigner, {
    // Smart-wallet factory allowlist. Empty = deny all ERC-6492 factory calls.
    eip6492AllowedFactories: [],
  }),
);

const app = express();
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true, network: NETWORK, address: evmAccount.address });
});

app.post("/verify", async (req, res) => {
  try {
    const { paymentPayload, paymentRequirements } = req.body as {
      paymentPayload: PaymentPayload;
      paymentRequirements: PaymentRequirements;
    };
    if (!paymentPayload || !paymentRequirements) {
      return res
        .status(400)
        .json({ error: "Missing paymentPayload or paymentRequirements" });
    }
    const response: VerifyResponse = await facilitator.verify(
      paymentPayload,
      paymentRequirements,
    );
    res.json(response);
  } catch (error) {
    console.error("Verify error:", error);
    res.status(500).json({
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.post("/settle", async (req, res) => {
  try {
    const { paymentPayload, paymentRequirements } = req.body;
    if (!paymentPayload || !paymentRequirements) {
      return res
        .status(400)
        .json({ error: "Missing paymentPayload or paymentRequirements" });
    }
    const response: SettleResponse = await facilitator.settle(
      paymentPayload as PaymentPayload,
      paymentRequirements as PaymentRequirements,
    );
    res.json(response);
  } catch (error) {
    console.error("Settle error:", error);
    if (
      error instanceof Error &&
      error.message.includes("Settlement aborted:")
    ) {
      return res.json({
        success: false,
        errorReason: error.message.replace("Settlement aborted: ", ""),
        network: req.body?.paymentPayload?.network || "unknown",
      } as SettleResponse);
    }
    res.status(500).json({
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.get("/supported", async (_req, res) => {
  try {
    res.json(facilitator.getSupported());
  } catch (error) {
    console.error("Supported error:", error);
    res.status(500).json({
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.listen(parseInt(PORT), () => {
  console.log(`TRDEFI Arc facilitator listening on http://localhost:${PORT}`);
});
