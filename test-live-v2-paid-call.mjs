/**
 * Canli uctan uca x402 testi — V2 PAYMENT-SIGNATURE basligi ile.
 *
 * ONCEKI TESTLERIMIZ KENDI ELIMIZLE X-PAYMENT (v1) GONDERDIIGI ICIN TRANSPORT
 * UYUMLULUGUNU HIC OLCMEDIK. Bu tek bir paid call yapar:
 *   live route -> PAYMENT-SIGNATURE header -> CDP facilitator verify+settle -> 200
 * Ardindan bakiyeleri zincirden dogrular.
 *
 * Tek settle eder (sadece route uzerinden).
 *
 * >>> DIKKAT: BU TEST GERCEKTEN 0.02 USDC HARCAR. <<<
 *     Gerektiginde calistir, bir regresyon testi gibi "her seferinde" calistirma.
 *
 * Kullanim: node test-live-v2-paid-call.mjs
 *
 * NOT: EIP-3009 nonce'u ARBITRARY 32 bayttir, sirali EIP-2612 sayaci DEGILDIR.
 * FiatTokenV2'de `nonces(address)` 0 doner ve nonce 0 harcanmis oldugu icin
 * transfer "authorization is used or canceled" ile revert eder.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { createPublicClient, http, parseAbi, getAddress, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const ENVFILE = "C:/Users/cemya/.config/opencode/secrets.env";
const g = (k) => {
  const m = fs.readFileSync(ENVFILE, "utf8").match(new RegExp("^\\s*" + k + "\\s*=\\s*(.+)$", "m"));
  return m ? m[1].trim() : null;
};

const RESOURCE = "https://yield.trdefi.com/v1/positions";
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const PAY_TO = getAddress("0x4C96dA02d7120BFb81594d0e924B237e0c74660d");
const AMOUNT = 20000n; // $0.02

const base = defineChain({
  id: 8453,
  name: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] } },
  transport: { default: { http: ["https://base-rpc.publicnode.com"] } },
});

const tk = g("TAKER_PRIVATE_KEY");
if (!tk) throw new Error("TAKER_PRIVATE_KEY yok");
const taker = privateKeyToAccount(tk.startsWith("0x") ? tk : "0x" + tk);

const pc = createPublicClient({ chain: base, transport: http() });
const abi = parseAbi([
  "function nonces(address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

const bal = async (a) => (await pc.readContract({ address: USDC, abi, functionName: "balanceOf", args: [a] })).toString();

const takerBefore = await bal(taker.address);
const payToBefore = await bal(PAY_TO);
console.log("payer      :", taker.address);
console.log("payTo      :", PAY_TO);
console.log("payer  once:", takerBefore, "USDC");
console.log("payTo  once:", payToBefore, "USDC");
if (BigInt(takerBefore) < AMOUNT) throw new Error("payer Base USDC yetersiz");

// --- 402 challenge'i canli sunucudan al ---
const challengeRes = await fetch(RESOURCE, { method: "POST" });
const challenge = await challengeRes.json();
const option = challenge.accepts.find((a) => a.network === "eip155:8453");
if (!option) throw new Error("Base rayi challenge'ta yok");
console.log("\nchallenge  : network", option.network, "| amount", option.amount, "| extra", JSON.stringify(option.extra));

// --- EIP-3009 imzasi (domain challenge extra'sindan gelir) ---
// EIP-3009 nonces are arbitrary 32-byte values, NOT the sequential EIP-2612
// counter. Reading `nonces(address)` on FiatTokenV2 hands back 0, and nonce 0
// is already spent -> "authorization is used or canceled". Use random bytes.
const now = Math.floor(Date.now() / 1000);
const validAfter = 0;
const validBefore = now + 3600;
const nonce = "0x" + crypto.randomBytes(32).toString("hex");

const domain = {
  name: option.extra.name,
  version: option.extra.version,
  chainId: 8453,
  verifyingContract: USDC,
};
const types = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};
const message = { from: taker.address, to: PAY_TO, value: AMOUNT, validAfter: BigInt(validAfter), validBefore: BigInt(validBefore), nonce };
const signature = await taker.signTypedData({ domain, types, message, primaryType: "TransferWithAuthorization" });

// --- x402 v2 payment payload ---
// `accepted` must be a clean PaymentRequirements object. Passing the raw
// challenge option through (which carries resource/description/mimeType/
// maxAmountRequired) makes CDP's v2 validator answer `invalid_payload`.
const accepted = {
  scheme: "exact",
  network: "eip155:8453",
  amount: AMOUNT.toString(),
  asset: USDC,
  payTo: PAY_TO,
  maxTimeoutSeconds: 3600,
  extra: { name: option.extra.name, version: option.extra.version },
};
const paymentPayload = {
  x402Version: 2,
  resource: { url: RESOURCE, description: "TRDEFI prepare request", mimeType: "application/json" },
  accepted,
  payload: {
    authorizationType: "eip3009",
    signature,
    authorization: {
      from: taker.address,
      to: PAY_TO,
      value: AMOUNT.toString(),
      validAfter: String(validAfter),
      validBefore: String(validBefore),
      nonce,
    },
  },
};
const header = Buffer.from(JSON.stringify(paymentPayload)).toString("base64");

// --- TEK paid call, V2 basligiyla ---
console.log("\n[paid call] POST /v1/positions  (header: payment-signature)");
const res = await fetch(RESOURCE, {
  method: "POST",
  headers: { "content-type": "application/json", "payment-signature": header },
  body: JSON.stringify({
    chain: "base",
    wallet: taker.address,
    deposits: [
      { symbol: "USDC", amount: "1000000" },
      { symbol: "EURC", amount: "900000" },
    ],
    makerFeeBps: 30,
  }),
});

console.log("  HTTP", res.status);
const payRespHeader = res.headers.get("payment-response");
const v1PayRespHeader = res.headers.get("x-payment-response");
console.log("  PAYMENT-RESPONSE      :", payRespHeader ? "VAR ✓" : "YOK ✗");
console.log("  X-PAYMENT-RESPONSE(v1):", v1PayRespHeader ? "VAR ✓" : "YOK ✗");
if (payRespHeader) {
  const decoded = JSON.parse(Buffer.from(payRespHeader, "base64").toString("utf8"));
  console.log("  decoded               :", JSON.stringify(decoded));
}

const body = await res.json();
if (body.reason) console.log("  reason                :", body.reason);
if (body.error) console.log("  error                 :", body.error.code, "-", body.error.message);
if (body.meta?.payment) console.log("  meta.payment          :", JSON.stringify(body.meta.payment));
if (body.data?.strategyHash) console.log("  strategyHash          :", body.data.strategyHash);

await new Promise((r) => setTimeout(r, 6000));

const takerAfter = await bal(taker.address);
const payToAfter = await bal(PAY_TO);
console.log("\nzincir dogrulamasi:");
console.log("  payer  sonra:", takerAfter, "| fark", (BigInt(takerBefore) - BigInt(takerAfter)).toString());
console.log("  payTo  sonra:", payToAfter, "| fark", (BigInt(payToAfter) - BigInt(payToBefore)).toString());

const pass =
  res.status === 200 &&
  !!payRespHeader &&
  body.meta?.payment?.settled === true &&
  BigInt(payToAfter) - BigInt(payToBefore) === AMOUNT &&
  BigInt(takerBefore) - BigInt(takerAfter) === AMOUNT;

console.log("\nRESULT:", pass ? "PASS — V2 basligiyla uctan uca settle dogrulandi" : "FAIL");
process.exit(pass ? 0 : 1);