/**
 * A15 — x402 challenge/EIP-712 consistency audit (READ-ONLY).
 *
 * Guards the one thing that can silently break a rail: the EIP-712 `extra`
 * we advertise in the 402 challenge must equal the asset's ON-CHAIN
 * `name()`/`version()`, because the facilitator rebuilds the verification
 * domain from `extra` alone. A wrong `extra.name` yields
 * `invalid_exact_evm_invalid_signature` on the payer, i.e. a broken rail
 * that still looks healthy from the outside.
 *
 * This script deliberately:
 *   - signs nothing,
 *   - spends nothing,
 *   - writes nothing on-chain,
 *   - needs no private key and no API key.
 *
 * It reads the LIVE challenge from the deployed server (so it catches
 * production drift, not just source drift) and cross-checks it against
 * on-chain token metadata for every rail.
 *
 * Usage: npm run audit   (from arc-facilitator/)
 * Exit code 0 = all rails consistent, 1 = at least one mismatch.
 */

const YIELD_ORIGIN = process.env.AUDIT_YIELD_ORIGIN || "https://yield.trdefi.com";
const FACILITATOR = process.env.AUDIT_FACILITATOR || "https://trdefi-arc-facilitator.netlify.app";

// rail -> RPC endpoints used to read authoritative on-chain token metadata.
// Public endpoints rate-limit aggressively (HTTP 429), so each rail has
// fallbacks and we retry with backoff before giving up.
const RPC = {
  "eip155:8453": ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.llamarpc.com"],
  "eip155:5042": ["https://rpc.mainnet.arc.io", "https://rpc.arc.network"],
};

const ROUTES = ["/v1/positions", "/v1/swaps"];

let failures = 0;
let checks = 0;

function ok(label, detail = "") {
  checks++;
  console.log(`  PASS  ${label}${detail ? "  " + detail : ""}`);
}
function fail(label, detail = "") {
  checks++;
  failures++;
  console.log(`  FAIL  ${label}${detail ? "  " + detail : ""}`);
}
function assert(cond, label, detail) {
  cond ? ok(label, detail) : fail(label, detail);
  return cond;
}
function section(t) {
  console.log(`\n${t}`);
}

/* ---------- minimal ABI decoding (no viem dependency at runtime) ---------- */

let rpcId = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rawRpc(url, method, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  if (res.status === 429) throw new Error(`HTTP 429 rate-limited`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

/** Try each endpoint for the rail, with backoff, until one answers. */
async function rpc(network, method, params) {
  const urls = RPC[network];
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of urls) {
      try {
        return await rawRpc(url, method, params);
      } catch (e) {
        last = e;
        await sleep(400 * (attempt + 1));
      }
    }
  }
  throw new Error(`${network} ${method}: ${last?.message || "unreachable"}`);
}

const SELECTORS = {
  decimals: "0x313ce567", // decimals()
  name: "0x06fdde03", // name()
  version: "0x54fd4d50", // version()
};

async function ethCall(network, to, data) {
  return rpc(network, "eth_call", [{ to, data }, "latest"]);
}

function decodeString(hex) {
  if (!hex || hex === "0x") return "";
  const body = hex.slice(2);
  const words = body.match(/.{64}/g) || [];
  // single dynamic string: word0 = offset, word1 = length, then the bytes
  if (words.length < 2) return "";
  const len = parseInt(words[1], 16);
  const bytes = Buffer.alloc(len);
  const start = 128;
  for (let i = 0; i < len; i++) {
    const wordIndex = Math.floor((start + i) / 64);
    const offsetInWord = (start + i) % 64;
    const w = words[wordIndex];
    if (!w) break;
    bytes[i] = parseInt(w.slice(offsetInWord * 2, offsetInWord * 2 + 2), 16);
  }
  return bytes.toString("utf8");
}

async function tokenMeta(network, asset) {
  const [dec, name, ver] = await Promise.all([
    ethCall(network, asset, SELECTORS.decimals),
    ethCall(network, asset, SELECTORS.name),
    ethCall(network, asset, SELECTORS.version),
  ]);
  return {
    decimals: parseInt(dec, 16),
    name: decodeString(name),
    version: decodeString(ver),
    chainId: parseInt(await rpc(network, "eth_chainId", []), 16),
  };
}

/* ---------- live challenge ---------- */

/** fetch with a couple of retries so a transient 5xx doesn't fail the audit */
async function httpGet(url, init) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      last = e;
      await sleep(500 * (i + 1));
    }
  }
  throw last;
}

async function liveChallenge(route) {
  const res = await httpGet(`${YIELD_ORIGIN}${route}`, { method: "POST" });
  if (res.status !== 402) throw new Error(`${route} expected 402, got ${res.status}`);
  const hdr = res.headers.get("payment-required");
  if (!hdr) throw new Error(`${route} missing PAYMENT-REQUIRED header`);
  return {
    fromHeader: JSON.parse(Buffer.from(hdr, "base64").toString("utf8")),
    fromBody: await res.json(),
  };
}

/* ---------- the audit ---------- */

async function main() {
  console.log(`A15 x402 challenge/EIP-712 consistency audit`);
  console.log(`yield:       ${YIELD_ORIGIN}`);
  console.log(`facilitator: ${FACILITATOR}`);
  console.log(`mode:        READ-ONLY (no key, no signature, no settlement)`);

  section("1) Facilitator surface");
  const sup = await (await httpGet(`${FACILITATOR}/supported`)).json();
  const arcRail = sup.kinds?.find((k) => k.network === "eip155:5042");
  assert(!!arcRail, "facilitator advertises eip155:5042");
  assert(arcRail?.scheme === "exact", "facilitator scheme is exact", arcRail?.scheme || "-");
  const facSigner = sup.signers?.["eip155:*"]?.[0];
  assert(!!facSigner, "facilitator publishes a signer", facSigner || "-");

  const challengeByRoute = new Map();
  for (const route of ROUTES) {
    section(`2) Live challenge ${route}`);
    let ch;
    try {
      ch = await liveChallenge(route);
      challengeByRoute.set(route, ch);
      ok("402 + PAYMENT-REQUIRED header present");
    } catch (e) {
      fail("challenge reachable", e.message);
      continue;
    }

    // header and body must agree — a drift between them breaks some clients only
    const h = JSON.stringify(ch.fromHeader);
    const b = JSON.stringify(ch.fromBody);
    assert(h === b, "header challenge === body challenge");

    // both paid routes must advertise identical options
    const accepts = ch.fromHeader.accepts || [];
    assert(accepts.length >= 2, "at least two rails offered", `count=${accepts.length}`);

    const payTos = new Set();
    for (const a of accepts) {
      payTos.add((a.payTo || "").toLowerCase());
    }
    assert(payTos.size === 1, "payTo identical across rails", [...payTos].join(","));

    for (const a of accepts) {
      const tag = `${a.network} ${a.asset?.slice(0, 10)}…`;
      assert(a.scheme === "exact", `[${tag}] scheme exact`, a.scheme);

      // chainId encoded in CAIP must match the chain the token actually lives on
      const caip = a.network?.split(":")[1];
      const meta = await tokenMeta(a.network, a.asset);
      assert(Number(caip) === meta.chainId, `[${tag}] CAIP chainId == on-chain chainId`, `${caip} vs ${meta.chainId}`);

      // THE core A15 invariant
      assert(
        a.extra?.name === meta.name,
        `[${tag}] extra.name == token name()`,
        `challenge="${a.extra?.name}" onchain="${meta.name}"`,
      );
      assert(
        a.extra?.version === meta.version,
        `[${tag}] extra.version == token version()`,
        `challenge="${a.extra?.version}" onchain="${meta.version}"`,
      );

      // amount math must use the asset's real decimals
      const amt = BigInt(a.amount);
      const maxAmt = BigInt(a.maxAmountRequired);
      assert(amt === maxAmt, `[${tag}] amount == maxAmountRequired`, `${a.amount}/${a.maxAmountRequired}`);
      const usd = Number(amt) / 10 ** meta.decimals;
      assert(meta.decimals === 6, `[${tag}] asset decimals == 6`, `onchain=${meta.decimals}`);
      assert(usd > 0 && usd < 1, `[${tag}] charge is a sub-$1 probe`, `$${usd.toFixed(5)}`);
      console.log(`        ${tag} ${meta.name} v${meta.version} ${meta.decimals}dp -> $${usd.toFixed(5)}`);
    }
  }

  // cross-route: the two paid routes must not drift apart
  section("3) Cross-route consistency");
  const opts = [...challengeByRoute.values()].map((c) =>
    JSON.stringify((c.fromHeader.accepts || []).map((a) => [a.network, a.asset, a.amount, a.extra])),
  );
  assert(opts.every((o) => o === opts[0]), "all paid routes advertise identical options");

  section("Result");
  console.log(`  ${checks - failures}/${checks} checks passed`);
  if (failures) {
    console.log(`\n  A rail is INCONSISTENT. Paid calls on it will fail signature verification.`);
    console.log(`  Do not "fix" extra by guessing a name - read the token's name() on chain.`);
    process.exit(1);
  }
  console.log(`\n  All rails consistent. challenge extra == on-chain EIP-712 domain.`);
}

main().catch((e) => {
  console.error(`\nAUDIT ERROR: ${e.message}`);
  process.exit(2);
});
