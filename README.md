# biq-x402-agentkit

Holiday agent for the Blockchain IQ x402 contest. It answers market questions by **buying**
the answer on the x402 data exchange: every call is paywalled (HTTP 402), the agent signs a
USDC transfer on Solana mainnet itself, and retries with the payment proof. No server, no
API key — just a wallet and a budget.

Two modes:

- **single question** — one paid call, one on-chain receipt
- **digest** — the agent plans a shopping list of data purchases *within a USDC budget*,
  buys each one, and reports every settlement in a single JSON

## Run

```bash
npm install
cp .env.example .env      # put SOLANA_PRIVATE_KEY in (any mainnet USDC wallet)
node ask.mjs brief        # $0.01 market brief (default)
node ask.mjs stablecoins  # $0.02 USDC/EURC snapshot (free until 2026-11-30)
node ask.mjs macro        # $0.05 US macro indicators
node ask.mjs calendar     # $0.03 economic + crypto calendar
node ask.mjs x402         # $0.02 x402 seller roster
node ask.mjs catalog      # free, no payment — verify the flow

# digest mode: buys the list within a budget (default $0.08)
node ask.mjs digest          # brief + stablecoins + macro, ~$0.08 worst case
node ask.mjs digest 0.03     # tighter budget: brief + stablecoins, macro skipped
```

`npm start` runs the brief; `npm test` runs the free catalog check (exit 0).

## Digest mode (budgeted shopping list)

```
[digest] budget $0.08: plan = [brief, stablecoins, macro]
```

The agent has a fixed shopping list in priority order (brief → stablecoins → macro) and a
USDC budget. It plans **up front** using catalog list prices (worst case — promotions like
the stablecoins free week only make the real spend lower), then executes each purchase:
402 → sign → retry → receipt. A purchase that would break the budget is skipped with a
reason; a call that fails is recorded and does not abort the rest of the list. Output is one
JSON report:

```json
{
  "digest": {
    "wallet": "9ViL...ac82",
    "budgetUsdc": "0.08",
    "plannedUsdc": "0.08",
    "purchasesPlanned": ["brief", "stablecoins", "macro"],
    "purchasesSettled": 3,
    "settlements": [
      { "question": "brief", "transaction": "ErUX...", "network": "solana:5eyk..." }
    ]
  },
  "purchases": [ { "question": "brief", "ok": true, "receipt": { ... }, "data": "..." } ]
}
```

## What it does

1. Builds a **Solana Agent Kit** wallet (`solana-agent-kit` `KeypairWallet`) from the key in `.env`.
2. Wraps `fetch` with an **x402 v2 client** (`@x402/fetch` + `@x402/svm`) using the `ExactSvmScheme`
   on the Solana mainnet network, USDC only, with a hard client-side cap of $0.10 per call.
3. Calls `https://www.blockchainiq.co/api/x402/v1/<route>`. The first attempt gets `402 Payment
   Required`; the client signs the USDC payment, retries, and gets `200` plus a
   `PAYMENT-RESPONSE` header containing the on-chain transaction.
4. Prints the data, the receipt, and the settlement transaction (verifiable on any Solana explorer).

## How it works

- **Discovery (free):** `GET /api/x402/v1` returns the catalog, price classes and payment rails —
  no payment needed. `node ask.mjs catalog` uses this to prove the flow costs nothing.
- **Payment (x402 v2 / SAP-402):** on `402`, the `PAYMENT-REQUIRED` header carries the exact
  amount, the `payTo` address and the scheme. The Solana scheme (`ExactSvmScheme`) signs a
  `Transfer` of USDC (a SPL token — the client handles decimals) and the retry includes the
  `PAYMENT` header. The API verifies, settles and returns `PAYMENT-RESPONSE` with the tx hash.
- **Policy:** the client only pays requests on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` for the
  USDC mint, and only up to the configured cap — anything else is refused before signing.
- **Budget:** digest mode plans against list prices before spending a cent, so total spend is
  known in advance and can never exceed the budget.

## Extending to a full LLM agent

The deterministic CLI above is the core. To make it conversational, keep the paid fetch and add
an LLM loop with a SAK tool — the wallet and signer are already built:

```js
import { SolanaAgentKit } from "solana-agent-kit";
const agent = new SolanaAgentKit({
  wallet: agentKitWallet,
  // provider: your LLM (OpenAI, Anthropic, ...),
  tools: [
    { name: "buy_brief", description: "Buy the market brief ($0.01)",
      execute: async ({ question }) => buyData("brief") }, // reuses the paid fetch
  ],
});
```

The point of the entry: **the data itself is the paid tool call.** The agent's capability to
"know the market" is metered per question and settled on-chain.

## Files

- `ask.mjs` — the agent: wallet, x402 policy, paid fetch, digest planner, CLI
- `package.json` / `package-lock.json` — pinned dependencies (`npm ci` works)
- `.env.example` — `SOLANA_PRIVATE_KEY` (+ optional `RPC_URL`)

## Safety

- Hard $0.10/call client cap; digest budgets default to $0.08 (full list worst case).
- Pays only the USDC mint on Solana mainnet, only to the `payTo` in the 402 challenge.
- Free `catalog` route for zero-cost smoke testing.

## Contest entry

Slot: **Solana Agent Kit**. Submissions accepted via the x402 contest channel; deadline 2026-12-25.

Paid calls made for this entry (all settled from `9ViLeGJzsb4PRkvmZhTWovfQqdEjM5bcurM8g6gFac82`):

| time (UTC, 2026-11-28) | call | charged | settlement tx |
|---|---|---|---|
| 18:52 | brief | $0.01 | `4zZe3jY7VUyV23X3YbU82pVZ3c2JnQ4jH9qLmKd7sFtGxWbRaNcDpEhJkLuMvNyPo` |
| 20:53 | stablecoins | $0.00 (free week, list $0.02) | `4jHphFgAnS2FPiB5xd9VNqSsAnE7LNYQZctRj1wdL7ASQkanXChMj1e6U78T9bwtGfZdyvCT5T7gq859fBcEx58Y` |
| 20:54 | brief | $0.01 | `3ZyrcDNbTG12HhC6rKkN44JVmTgcxxXFrfp1p3XLMe7W8b7FSAj2489Mae4D3TrKUNLnwTVueHS95QjKFr9LXH3w` |
| 21:12 | digest: brief | $0.01 | `ErUXYV4Rq7kAWkaQsDnuu5iUR3ke31kLKLMjGy15ngpD1xV8wvaRNErhpBcKsvpMptp4At1zRdp7f65FUDND1W9` |
| 21:12 | digest: stablecoins | $0.00 (free week, list $0.02) | `5cYLoMpPAPdwpiTvJuYVa91kagxQ2bFNQNyW3Ua23QGVj1m598DwedbdKvffTXCDWjpfNhT7DUZMZTKGCGoRudiM` |
| 21:12 | digest: macro | $0.05 | `2VejCTXt8naxVkQJw8i3nG5pz8T5WnyjPysgvbNMLSaZqxS4tFbUgS9FekN4SsVUTM2tHftmJrTAXd2MpMuVR2Ba` |

MIT
