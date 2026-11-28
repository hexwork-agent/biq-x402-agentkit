#!/usr/bin/env node
/**
 * biq-x402-agentkit — an agent that pays per call for market data.
 *
 * Solana Agent Kit wallet + x402 v2 (SAP-402) on Solana MAINNET.
 * The agent's only data source is the Blockchain IQ x402 API:
 * every call is paywalled (HTTP 402), the agent signs the USDC
 * transfer itself and retries with the payment proof.
 *
 * Usage:
 *   node ask.mjs brief            # $0.01 market brief (default)
 *   node ask.mjs stablecoins      # $0.02 USDC/EURC snapshot (free until 2026-11-30)
 *   node ask.mjs macro            # $0.05 US macro indicators
 *   node ask.mjs calendar         # $0.03 economic + crypto calendar
 *   node ask.mjs catalog          # free, no payment — verify the flow
 *
 * Env:
 *   SOLANA_PRIVATE_KEY  required. Base58 or JSON byte array of a Solana
 *                       keypair holding USDC on mainnet (the x402
 *                       facilitator pays the transaction fee; a tiny
 *                       amount of SOL is enough to be safe).
 *   RPC_URL             optional, default https://api.mainnet-beta.solana.com
 *   OPENAI_API_KEY      not used by the deterministic CLI. See README
 *                       "Extending to a full LLM agent" to wrap this
 *                       paid fetch into a conversational agent.
 */
import * as dotenv from "dotenv";
import { base58 } from "@scure/base";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactSvmScheme } from "@x402/svm";
import { KeypairWallet } from "solana-agent-kit";
import { Keypair } from "@solana/web3.js";

dotenv.config();

const SOLANA_MAINNET_CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const USDC_MAINNET_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MAX_PAYMENT_ATOMIC = 100_000n; // hard safety cap: $0.10 USDC per call
const API_ROOT = "https://www.blockchainiq.co";

/** question keyword -> { path, price, label } */
const ROUTES = {
  brief: { path: "/api/x402/v1/brief", price: "$0.01", label: "Market brief" },
  stablecoins: { path: "/api/x402/v1/stablecoins", price: "$0.02 (free until 2026-11-30)", label: "Circle USDC + EURC snapshot" },
  macro: { path: "/api/x402/v1/macro", price: "$0.05", label: "US macro indicators" },
  calendar: { path: "/api/x402/v1/calendar", price: "$0.03", label: "Economic + crypto calendar" },
  x402: { path: "/api/x402/v1/x402-market", price: "$0.02", label: "x402 seller roster" },
  catalog: { path: "/api/x402/v1", price: "free", label: "API catalog (no payment)" },
};

function loadSecret() {
  const raw = (process.env.SOLANA_PRIVATE_KEY || "").trim();
  if (!raw) {
    console.error("Set SOLANA_PRIVATE_KEY (base58 or JSON byte array) of a mainnet USDC wallet.");
    process.exit(2);
  }
  if (raw.startsWith("[")) return new Uint8Array(JSON.parse(raw));
  return base58.decode(raw);
}

async function buildPaidFetch(secret) {
  // 1) Agent Kit wallet identity (same key the x402 signer uses).
  const agentKitKeypair = Keypair.fromSecretKey(secret);
  const agentKitWallet = new KeypairWallet(agentKitKeypair);
  console.error(`[wallet] agent: ${agentKitWallet.publicKey.toBase58()}`);

  // 2) x402 v2 client: exact scheme on Solana mainnet, USDC only, capped.
  const signer = await createKeyPairSignerFromBytes(secret);
  const client = new x402Client();
  client.registerPolicy((_version, requirements) =>
    requirements.filter(
      (r) =>
        r.network === SOLANA_MAINNET_CAIP2 &&
        r.asset === USDC_MAINNET_MINT &&
        BigInt(r.amount) <= MAX_PAYMENT_ATOMIC,
    ),
  );
  client.register("solana:*", new ExactSvmScheme(signer));
  return wrapFetchWithPayment(fetch, client);
}

function paymentReceipt(res) {
  const header = res.headers.get("PAYMENT-RESPONSE");
  if (!header) return null;
  try {
    const decoded = decodePaymentResponseHeader(header);
    return decoded;
  } catch {
    return { raw: header.slice(0, 200) };
  }
}

async function main() {
  const question = (process.argv[2] || "brief").toLowerCase();
  const route = ROUTES[question] || ROUTES.brief;
  const secret = loadSecret();
  const fetchWithPayment = await buildPaidFetch(secret);

  console.error(`[ask] ${route.label} via x402 — price ${route.price}`);
  const t0 = Date.now();
  const res = await fetchWithPayment(API_ROOT + route.path);
  const ms = Date.now() - t0;

  if (!res.ok) {
    const body = (await res.text()).slice(0, 400);
    console.error(`[fail] HTTP ${res.status}: ${body}`);
    process.exit(1);
  }
  const data = await res.json();
  const receipt = paymentReceipt(res);

  console.log(JSON.stringify({ question, route: route.path, price: route.price, latencyMs: ms }, null, 2));
  if (receipt) {
    console.log("\nPAYMENT RECEIPT (PAYMENT-RESPONSE):");
    console.log(JSON.stringify(receipt, null, 2));
  }
  console.log(`\nDATA (truncated to 2000 chars):`);
  const s = JSON.stringify(data);
  console.log(s.length > 2000 ? s.slice(0, 2000) + " ..." : s);
}

main().catch((e) => {
  console.error("[error]", e);
  process.exit(1);
});
