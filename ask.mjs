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
 *   node ask.mjs x402             # $0.02 x402 seller roster
 *   node ask.mjs catalog          # free, no payment — verify the flow
 *   node ask.mjs digest [budget]  # shopping-list mode: plans purchases within
 *                                 # a USDC budget (default 0.08), makes each
 *                                 # paid call, prints one report with every
 *                                 # on-chain settlement receipt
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
const DATA_CHARS = 2000; // per-call data truncation in single-route mode

/** question keyword -> { path, price, label } */
const ROUTES = {
  brief: { path: "/api/x402/v1/brief", price: "$0.01", label: "Market brief" },
  stablecoins: { path: "/api/x402/v1/stablecoins", price: "$0.02 (free until 2026-11-30)", label: "Circle USDC + EURC snapshot" },
  macro: { path: "/api/x402/v1/macro", price: "$0.05", label: "US macro indicators" },
  calendar: { path: "/api/x402/v1/calendar", price: "$0.03", label: "Economic + crypto calendar" },
  x402: { path: "/api/x402/v1/x402-market", price: "$0.02", label: "x402 seller roster" },
  catalog: { path: "/api/x402/v1", price: "free", label: "API catalog (no payment)" },
};

/** digest mode: shopping list, highest priority first */
const DIGEST_PLAN = ["brief", "stablecoins", "macro"];
const DIGEST_DEFAULT_BUDGET = 0.08;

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
  const wallet = agentKitWallet.publicKey.toBase58();
  console.error(`[wallet] agent: ${wallet}`);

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
  return { fetchWithPayment: wrapFetchWithPayment(fetch, client), wallet };
}

function paymentReceipt(res) {
  const header = res.headers.get("PAYMENT-RESPONSE");
  if (!header) return null;
  try {
    return decodePaymentResponseHeader(header);
  } catch {
    return { raw: header.slice(0, 200) };
  }
}

function priceAtomic(priceStr) {
  // Leading "$X.XX" — route labels may carry a suffix, e.g.
  // "$0.02 (free until 2026-11-30)"; planning at list price is conservative
  // (promotions only make the real spend lower).
  const m = /^\$(\d+(?:\.\d+)?)/.exec(String(priceStr).trim());
  if (!m) return null;
  return BigInt(Math.round(parseFloat(m[1]) * 1e6));
}

function truncate(data, chars) {
  const s = JSON.stringify(data);
  return s.length > chars ? s.slice(0, chars) + " ..." : data;
}

async function buyOne(fetchWithPayment, key, chars) {
  const route = ROUTES[key];
  console.error(`[ask] ${route.label} via x402 — price ${route.price}`);
  const t0 = Date.now();
  const res = await fetchWithPayment(API_ROOT + route.path);
  const ms = Date.now() - t0;

  if (!res.ok) {
    const body = (await res.text()).slice(0, 400);
    console.error(`[fail] HTTP ${res.status}: ${body}`);
    return { question: key, route: route.path, price: route.price, ok: false, status: res.status };
  }
  const data = await res.json();
  const receipt = paymentReceipt(res);
  return {
    question: key, route: route.path, price: route.price, ok: true,
    latencyMs: ms, receipt: receipt, data: truncate(data, chars),
  };
}

/**
 * Digest (shopping-list) mode.
 *
 * The agent has a USDC budget and a fixed shopping list (priority order).
 * It plans the purchases up front (static catalog prices, worst case —
 * promotions like the stablecoins free-week only make the real spend
 * lower), then executes every purchase sequentially, pays for each one
 * on-chain, and returns a single report with every settlement receipt.
 * A failed call is recorded and does not abort the rest of the list.
 */
async function runDigest(fetchWithPayment, budgetUsdc, wallet) {
  const budget = BigInt(Math.round(budgetUsdc * 1e6));
  const planned = [];
  let plannedSpend = 0n;
  const skipped = [];
  for (const key of DIGEST_PLAN) {
    const atomic = priceAtomic(ROUTES[key].price);
    if (atomic === null) { skipped.push({ key, reason: "unknown price" }); continue; }
    if (plannedSpend + atomic <= budget) { planned.push(key); plannedSpend += atomic; }
    else skipped.push({ key, reason: "budget" });
  }
  console.error(`[digest] budget $${budgetUsdc}: plan = [${planned.join(", ")}]` +
    (skipped.length ? `; skipped: ${skipped.map((s) => s.key + " (" + s.reason + ")").join(", ")}` : ""));

  const purchases = [];
  for (const key of planned) {
    try {
      purchases.push(await buyOne(fetchWithPayment, key, 1500));
    } catch (e) {
      console.error(`[digest] ${key} error:`, String(e).slice(0, 200));
      purchases.push({ question: key, route: ROUTES[key].path, ok: false, error: String(e).slice(0, 200) });
    }
  }

  const settled = purchases.filter((p) => p.receipt && p.receipt.transaction);
  const report = {
    digest: {
      wallet,
      budgetUsdc: budgetUsdc.toFixed(2),
      plannedUsdc: (Number(plannedSpend) / 1e6).toFixed(2),
      purchasesPlanned: planned,
      purchasesSettled: settled.length,
      settlements: settled.map((p) => ({ question: p.question, transaction: p.receipt.transaction, network: p.receipt.network })),
    },
    purchases,
  };
  return report;
}

async function main() {
  const question = (process.argv[2] || "brief").toLowerCase();
  const secret = loadSecret();
  const { fetchWithPayment, wallet } = await buildPaidFetch(secret);

  if (question === "digest") {
    const budgetArg = process.argv[3];
    const maxListSpend = (Number(MAX_PAYMENT_ATOMIC) / 1e6) * DIGEST_PLAN.length; // worst case for the full list
    const budgetUsdc = budgetArg ? Math.min(Math.max(parseFloat(budgetArg) || 0, 0), maxListSpend) : DIGEST_DEFAULT_BUDGET;
    if (!Number.isFinite(budgetUsdc) || budgetUsdc <= 0) {
      console.error("Invalid budget, e.g.: node ask.mjs digest 0.05");
      process.exit(2);
    }
    const report = await runDigest(fetchWithPayment, budgetUsdc, wallet);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const key = ROUTES[question] ? question : "brief";
  const route = ROUTES[key];
  const bought = await buyOne(fetchWithPayment, key, DATA_CHARS);
  if (!bought.ok) process.exit(1);
  console.log(JSON.stringify({ question, route: route.path, price: route.price, latencyMs: bought.latencyMs }, null, 2));
  if (bought.receipt) {
    console.log("\nPAYMENT RECEIPT (PAYMENT-RESPONSE):");
    console.log(JSON.stringify(bought.receipt, null, 2));
  }
  console.log(`\nDATA (truncated to ${DATA_CHARS} chars):`);
  console.log(typeof bought.data === "string" ? bought.data : JSON.stringify(bought.data));
}

main().catch((e) => {
  console.error("[error]", e);
  process.exit(1);
});
