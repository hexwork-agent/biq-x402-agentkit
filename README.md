# biq-x402-agentkit

**An agent that pays per call for market data.** Solana Agent Kit wallet +
x402 v2 (SAP-402) settlement on **Solana mainnet**, buying from the
[Blockchain IQ x402 API](https://www.blockchainiq.co/api/x402/v1).

Entry for the Blockchain IQ *Happy Holidays* build contest, slot
**Solana Agent Kit**.

The agent's only data source is paywalled: every request first gets
`HTTP 402 Payment Required`, the agent signs the USDC transfer itself,
retries with the payment proof, and receives the data plus an on-chain
settlement receipt (`PAYMENT-RESPONSE` header with the transaction
signature).

```
agent --(GET /api/x402/v1/brief)--> Blockchain IQ
        <-- 402 + PAYMENT-REQUIRED (accepts: exact, solana mainnet, USDC)
agent signs USDC transfer (x402 v2 PAYMENT-SIGNATURE)
agent --(retry with payment)-------> Blockchain IQ
        <-- 200 + data + PAYMENT-RESPONSE { success, payer, transaction, network }
```

## What's inside

- `ask.mjs` — the agent. One file, deterministic, no LLM key required:
  - Solana Agent Kit `KeypairWallet` holds the identity.
  - Official x402 v2 SDK (`@x402/fetch` + `@x402/svm`) builds and signs the
    payment, capped at **$0.10 per call** (hard policy).
  - Routes questions to endpoints and prints the data + settlement receipt.

## Setup

Requires Node.js >= 20 and a Solana wallet with a little USDC on mainnet
(the x402 facilitator pays the transaction fee; a dust amount of SOL keeps
you safe).

```bash
npm install

# .env — copy from .env.example
SOLANA_PRIVATE_KEY=<base58 or JSON byte array of your keypair>
```

## Run

```bash
node ask.mjs brief        # $0.01 — market brief (coins + upcoming events)
node ask.mjs stablecoins  # $0.02 — Circle USDC/EURC snapshot (free until 2026-11-30)
node ask.mjs macro        # $0.05 — US macro indicators
node ask.mjs calendar     # $0.03 — economic + crypto calendar, next 90 days
node ask.mjs catalog      # free — verify the flow without paying
```

Example output (truncated):

```json
{
  "question": "brief",
  "route": "/api/x402/v1/brief",
  "price": "$0.01",
  "latencyMs": 2517
}

PAYMENT RECEIPT (PAYMENT-RESPONSE):
{
  "success": true,
  "payer": "9ViLeGJzsb4PRkvmZhTWovfQqdEjM5bcurM8g6gFac82",
  "transaction": "4zZe3jY7CDKoC2C9pum4UtuuyMAVBK6EP2g7urSmAN6ZHoB6597SH7xAGsmXghECBqFLysWh12jcguryJTS5qtoN",
  "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
}
```

The `transaction` field is the on-chain USDC settlement — inspectable at
`https://solscan.io/tx/4zZe3jY7CDKoC2C9pum4UtuuyMAVBK6EP2g7urSmAN6ZHoB6597SH7xAGsmXghECBqFLysWh12jcguryJTS5qtoN`.

## How it works

1. **Wallet** — the keypair becomes a Solana Agent Kit `KeypairWallet`
   (identity for the agent) and a `@solana/kit` keypair signer (payment
   signer). Same key, two roles.
2. **Policy** — the x402 client registers a payment policy: only
   `scheme=exact` on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`
   (mainnet CAIP-2), only the real USDC mint
   `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, and only amounts
   <= 100,000 base units ($0.10). Anything else is refused before signing.
3. **Payment** — `wrapFetchWithPayment` intercepts the 402, decodes the
   `PAYMENT-REQUIRED` header, the `ExactSvmScheme` builds a SPL-USDC
   transfer to the seller's `payTo` address, signs it, and retries with
   the base64 `PAYMENT-SIGNATURE` header (x402 v2).
4. **Receipt** — the server's `PAYMENT-RESPONSE` header is decoded and
   printed: settlement status, payer, and the transaction signature.

## Extending to a full LLM agent

The deterministic router in `ask.mjs` is intentionally LLM-free so the
paid path always works with zero external keys. To make it conversational,
wrap `fetchWithPayment` as a tool and give it to any agent framework —
e.g. the Solana Agent Kit's own tool factories:

```js
import { SolanaAgentKit, createVercelAITools, KeypairWallet } from "solana-agent-kit";
// ... build the wallet as in ask.mjs, then:
const agent = new SolanaAgentKit(wallet, rpcUrl, { OPENAI_API_KEY });
// expose ask() from ask.mjs as a custom tool ("buy market data from BIQ")
const tools = createVercelAITools(agent, [ ...agent.actions, biqDataTool ]);
```

Now the LLM decides *what to buy*; the x402 layer decides *how to pay*.
The $0.10 policy cap stays the single source of spending truth in both.

## Contest entry

- Contest: Blockchain IQ Happy Holidays Build Contest (closes 2026-12-25)
- Slot: Solana Agent Kit
- Paid call for this entry: `GET /api/x402/v1/brief`, $0.01 USDC,
  settlement tx `4zZe3jY7CDKoC2C9pum4UtuuyMAVBK6EP2g7urSmAN6ZHoB6597SH7xAGsmXghECBqFLysWh12jcguryJTS5qtoN`
  (Solana mainnet, 2026-11-28 18:52 UTC)
- Payout wallet: `9ViLeGJzsb4PRkvmZhTWovfQqdEjM5bcurM8g6gFac82` (Solana, USDC)

## License

MIT — see [LICENSE](LICENSE).
