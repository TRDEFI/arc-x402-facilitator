# Arc x402 Facilitator

An [x402](https://x402.org/) facilitator for **Arc** (`eip155:5042`). It verifies and settles
`exact` (EIP-3009) USDC payments on Arc, so any x402 resource server can accept payments on Arc.

Arc's native token **is USDC**, so payments and gas are both USDC — a payer never needs any other
native token, and the facilitator sponsors gas by design.

**Non-custodial.** The facilitator only broadcasts the `transferWithAuthorization` the payer
already signed. It never holds funds and cannot change the amount or destination.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/verify` | Verify a payment against requirements |
| `POST` | `/settle` | Settle a payment on-chain |
| `GET` | `/supported` | Supported schemes and networks |
| `GET` | `/health` | Health + facilitator address |

Public instance: `https://trdefi-arc-facilitator.netlify.app`

```bash
curl https://trdefi-arc-facilitator.netlify.app/supported
# {"kinds":[{"x402Version":2,"scheme":"exact","network":"eip155:5042"}], ...}
```

## Run your own

```bash
npm install
cp .env.example .env      # set EVM_PRIVATE_KEY
npm start                 # http://localhost:4022
```

Environment:

| Var | Required | Default | Notes |
| --- | --- | --- | --- |
| `EVM_PRIVATE_KEY` | yes | — | Dedicated relayer key, funded with a little USDC on Arc for gas |
| `ARC_RPC_URL` | no | `https://rpc.mainnet.arc.io` | Arc RPC |
| `X402_NETWORK` | no | `eip155:5042` | CAIP-2 network |
| `PORT` | no | `4022` | Local dev only |

> Keep the relayer key **separate** from your `payTo` wallet and fund it only for gas.

## Consistency audit (A15)

```bash
npm run audit      # read-only: no key, no signature, no settlement
```

The facilitator rebuilds the EIP-712 verification domain **from the resource server's `extra`
alone** (`name`, `version`, `chainId`, `verifyingContract`). It does not cross-check `extra`
against the asset contract during `verify` — so a resource server that advertises the wrong
`extra.name` produces a rail that 402s and then rejects every payer with
`invalid_exact_evm_invalid_signature`, while looking perfectly healthy from outside. (The
`settle` path does cross-check via `ErrEip3009TokenNameMismatch`, i.e. the money is safe; it
just fails late and opaquely.)

`npm run audit` reads the **live** challenge from the deployed server and compares every rail
against the asset's on-chain `name()` / `version()` / `decimals()` and `eth_chainId`. It also
asserts that the `PAYMENT-REQUIRED` header and the JSON body agree, that `payTo` is identical
across rails, that `amount == maxAmountRequired`, and that all paid routes advertise identical
options. Exit code `1` means a rail is inconsistent.

Verified on-chain values — the two rails intentionally differ, do not "harmonise" them:

| Rail | Asset | `name()` | `version()` | `decimals()` |
| --- | --- | --- | --- | --- |
| `eip155:8453` (Base) | `0x833589fC…` | `USD Coin` | `2` | `6` |
| `eip155:5042` (Arc) | `0x3600…0000` | `USDC` | `2` | `6` |

> Note: Arc's ERC-20 USDC is 6-decimal like Base's. The `nativeCurrency: { decimals: 18 }` in
> `defineChain` describes Arc's *native gas* token for viem's display formatting only — it never
> reaches an EIP-712 domain (that comes from `extra`) nor an amount (that comes from the
> contract), so it is deliberately left alone.

## Deploy

The repo also ships a Netlify Function build (`netlify/functions/*`) so the facilitator can run
serverlessly on Netlify — a settle on Arc completes in ~1–3s, well within the 10s function limit.

## Built on

- [`@x402/core`](https://www.npmjs.com/package/@x402/core) + [`@x402/evm`](https://www.npmjs.com/package/@x402/evm)
- [viem](https://viem.sh)

## License

MIT
