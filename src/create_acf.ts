import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type AccountInfo,
} from "@solana/web3.js";
import {
  NATIVE_MINT,
  getAssociatedTokenAddressSync,
  unpackAccount,
  unpackMint,
} from "@solana/spl-token";
import { DynamicBondingCurveClient } from "@meteora-ag/dynamic-bonding-curve-sdk";
import DLMM from "@meteora-ag/dlmm";
import type * as DlmmNs from "@meteora-ag/dlmm";
import BN from "bn.js";
import { searcher } from "jito-ts";
import { loadKeypair, loadRpcConfig } from "./utils/common";

const Dlmm = DLMM as typeof DLMM & typeof DlmmNs;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }
  return (
    "1".repeat(leadingZeros) +
    digits
      .reverse()
      .map((digit) => BASE58_ALPHABET[digit])
      .join("")
  );
}

const BASE_MINT = new PublicKey("aoTKJQaySWnKwBABtmgHcJcFZQ43GdAbvCGRhZs6b8o");
const QUOTE_MINT = NATIVE_MINT;
const KEYPAIR_FILE = "FILE_PATH";

const PRESET_FILTER = {
  binStep: 100,
  baseFeeBps: 100,
  collectFeeMode: 0 satisfies DlmmNs.CollectFeeMode,
  concreteFunctionType: 0 satisfies DlmmNs.ConcreteFunctionType,
};

const FDV_RANGE = {
  lower: 2_000_000,
  upper: 3_000_000,
  denomination: "USD" as "USD" | "SOL",
};

const SOL_USDC_PAIR = new PublicKey(
  "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
);
const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

const SELL_BPS_OF_LEFTOVER = 10_000;
const ACTIVE_BIN_OFFSET = -1;

// Keep ~10% over simulated use; Jito drops bundles that request far more CU than they consume.
const COMPUTE_UNIT_LIMITS = {
  withdrawLeftover: 25_000,
  createLbPair: 60_000,
  placeLimitOrder: 280_000,
  tip: 2_000,
};

const JITO_BLOCK_ENGINE_URL =
  process.env.BLOCK_ENGINE_URL ?? "singapore.mainnet.block-engine.jito.wtf";

const JITO_LEADER_LOOKAHEAD_SLOTS = Number(
  process.env.JITO_LEADER_LOOKAHEAD_SLOTS ?? 2,
);

const JITO_TIP_ACCOUNT = new PublicKey(
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
);

const JITO_TIP_LAMPORTS = Number(process.env.JITO_TIP_LAMPORTS ?? 3_000_000);

const SUBMIT_DEADLINE_MS = Number(process.env.SUBMIT_DEADLINE_MS ?? 120_000);

const JITO_MIN_CALL_INTERVAL_MS = 1_100;

const LANDING_POLL_MS = Number(process.env.LANDING_POLL_MS ?? 8_000);

const DRY_RUN = process.env.DRY_RUN === "1";
const MAX_TX_SIZE = 1232;

interface SimulatedTransactionResult {
  err: unknown;
  logs: string[] | null;
  unitsConsumed?: number | null;
}

interface SimulateBundleResult {
  summary:
    | "succeeded"
    | {
        failed: {
          error: unknown;
          tx_signature: string;
        };
      };
  transactionResults: SimulatedTransactionResult[];
}

async function simulateBundle(
  rpcEndpoint: string,
  transactions: VersionedTransaction[],
): Promise<SimulateBundleResult> {
  const response = await fetch(rpcEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateBundle",
      params: [
        {
          encodedTransactions: transactions.map((tx) =>
            Buffer.from(tx.serialize()).toString("base64"),
          ),
        },
        {
          transactionEncoding: "base64",
          simulationBank: "tip",
          skipSigVerify: false,
          replaceRecentBlockhash: false,
          preExecutionAccountsConfigs: transactions.map(() => null),
          postExecutionAccountsConfigs: transactions.map(() => null),
        },
      ],
    }),
  });

  const body = (await response.json()) as {
    result?: { value: SimulateBundleResult };
    error?: { code: number; message: string };
  };

  if (body.error) {
    throw new Error(
      `simulateBundle failed (${body.error.code}): ${body.error.message}`,
    );
  }
  if (!body.result) {
    throw new Error(
      `simulateBundle returned no result: ${JSON.stringify(body)}`,
    );
  }
  return body.result.value;
}

async function simulateEachTransaction(
  rpcEndpoint: string,
  transactions: VersionedTransaction[],
  labels: string[],
): Promise<void> {
  for (let index = 0; index < transactions.length; index += 1) {
    const label = labels[index] ?? `tx${index + 1}`;
    const result = await simulateBundle(
      rpcEndpoint,
      transactions.slice(0, index + 1),
    );
    const own = result.transactionResults[index];

    if (result.summary !== "succeeded" || !own || own.err) {
      console.error(
        (own?.logs ?? result.transactionResults.at(-1)?.logs ?? []).join("\n"),
      );
      throw new Error(
        `tx${index + 1} ${label} failed simulation: ${JSON.stringify(
          own?.err ?? result.summary,
        )}`,
      );
    }
    console.log(
      `  tx${index + 1} ${label}: ok, ${own.unitsConsumed ?? "?"} CU, ${transactions[index]!.serialize().length} bytes`,
    );
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function compileAndSign(
  tx: Transaction,
  blockhash: string,
  signers: Keypair[],
): VersionedTransaction {
  const payer = tx.feePayer ?? signers[0]?.publicKey;
  if (!payer) {
    throw new Error("transaction has no fee payer");
  }
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: tx.instructions,
  }).compileToV0Message();
  const versioned = new VersionedTransaction(message);
  versioned.sign(signers);
  return versioned;
}

function signatureOf(tx: VersionedTransaction): string {
  const signature = tx.signatures[0];
  if (!signature) {
    throw new Error("transaction is unsigned");
  }
  return encodeBase58(signature);
}

function errorText(error: unknown): string {
  if (!error || typeof error !== "object") {
    return String(error);
  }
  const { message, details } = error as {
    message?: unknown;
    details?: unknown;
  };
  return [message, details].filter(Boolean).join(" ");
}

function isExpiredBlockhashError(error: unknown): boolean {
  return /expired blockhash|blockhash expired|BlockhashExpired/i.test(
    errorText(error),
  );
}

function isAlreadyProcessedError(error: unknown): boolean {
  return /already processed/i.test(errorText(error));
}

function retryAfterMs(error: { message: string }): number | null {
  const match = /Retry after (\d+)\s*ms/i.exec(error.message);
  return match ? Number(match[1]) : null;
}

interface InflightBundleStatus {
  bundle_id: string;
  status: "Invalid" | "Pending" | "Failed" | "Landed";
  landed_slot: number | null;
}

async function httpSendBundle(
  transactions: VersionedTransaction[],
): Promise<
  { ok: true; value: string } | { ok: false; error: { message: string } }
> {
  try {
    const response = await fetch(
      `https://${JITO_BLOCK_ENGINE_URL}/api/v1/bundles`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "sendBundle",
          params: [
            transactions.map((tx) =>
              Buffer.from(tx.serialize()).toString("base64"),
            ),
            { encoding: "base64" },
          ],
        }),
      },
    );
    const body = (await response.json()) as {
      result?: string;
      error?: { code: number; message: string };
    };
    if (body.error) {
      return {
        ok: false,
        error: { message: `(${body.error.code}) ${body.error.message}` },
      };
    }
    if (body.result === undefined) {
      return {
        ok: false,
        error: { message: `no result: ${JSON.stringify(body)}` },
      };
    }
    return { ok: true, value: body.result };
  } catch (error) {
    return { ok: false, error: { message: String(error) } };
  }
}

async function fetchInflightStatuses(
  ids: string[],
): Promise<
  | { ok: true; value: InflightBundleStatus[] }
  | { ok: false; error: { message: string } }
> {
  try {
    const response = await fetch(
      `https://${JITO_BLOCK_ENGINE_URL}/api/v1/bundles`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getInflightBundleStatuses",
          params: [ids.slice(-5)],
        }),
      },
    );
    const body = (await response.json()) as {
      result?: { value: InflightBundleStatus[] };
      error?: { message: string };
    };
    if (body.error) {
      return { ok: false, error: { message: body.error.message } };
    }
    return { ok: true, value: body.result?.value ?? [] };
  } catch (error) {
    return { ok: false, error: { message: String(error) } };
  }
}

async function bundleLandedOnChain(
  connection: Connection,
  signatures: string[],
  hasLanded?: () => Promise<boolean>,
): Promise<boolean> {
  if (hasLanded && (await hasLanded())) {
    return true;
  }
  if (signatures.length === 0) {
    return false;
  }
  const { value } = await connection.getSignatureStatuses(signatures);
  const failed = value.find((status) => status?.err);
  if (failed) {
    throw new Error(
      `Bundle transaction failed on chain: ${JSON.stringify(failed.err)}`,
    );
  }
  return value.some((status) => status !== null && status.err === null);
}

function reportSignatures(signatures: string[]): void {
  for (const signature of signatures) {
    console.log(`Transaction: https://solscan.io/tx/${signature}`);
  }
}

async function submitBundleUntilLanded(
  connection: Connection,
  labels: string[],
  signAll: (blockhash: string) => VersionedTransaction[],
  hasLanded?: () => Promise<boolean>,
): Promise<void> {
  const simHash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  console.log("Simulating each transaction in bundle order...");
  await simulateEachTransaction(
    connection.rpcEndpoint,
    signAll(simHash),
    labels,
  );

  const client = searcher.searcherClient(JITO_BLOCK_ENGINE_URL);
  let deadline = Date.now() + SUBMIT_DEADLINE_MS;
  let nextJitoCallAt = 0;
  let backoffs = 0;
  let attempt = 0;
  const pending = new Map<string, string[]>();

  const paced = async <T, E extends { message: string }>(
    label: string,
    call: () => Promise<{ ok: true; value: T } | { ok: false; error: E }>,
  ): Promise<{ ok: true; value: T } | { ok: false; error: E }> => {
    const wait = nextJitoCallAt - Date.now();
    if (wait > 0) {
      await sleep(wait);
    }
    nextJitoCallAt = Date.now() + JITO_MIN_CALL_INTERVAL_MS;
    const result = await call();
    if (!result.ok) {
      const backoff = retryAfterMs(result.error);
      if (backoff !== null) {
        backoffs += 1;
        if (backoffs > 4) {
          throw new Error(
            "Block engine rate limiter keeps triggering; wait a few minutes and rerun",
          );
        }
        console.log(
          `  ${label}: rate limited, staying silent for ${Math.ceil(backoff / 1000)}s`,
        );
        nextJitoCallAt = Date.now() + backoff + 1_000;
        deadline += backoff + 1_000;
      }
    }
    return result;
  };

  const waitForJitoLeader = async (): Promise<void> => {
    while (Date.now() < deadline) {
      const next = await paced("getNextScheduledLeader", () =>
        client.getNextScheduledLeader(),
      );
      if (!next.ok) {
        if (retryAfterMs(next.error) !== null) {
          continue;
        }
        console.log(
          `getNextScheduledLeader failed (${next.error.message}), sending without a leader wait`,
        );
        return;
      }
      const slots = next.value.nextLeaderSlot - next.value.currentSlot;
      if (slots <= JITO_LEADER_LOOKAHEAD_SLOTS) {
        console.log(
          `Jito leader ${next.value.nextLeaderIdentity} in ${slots} slot${slots === 1 ? "" : "s"}`,
        );
        return;
      }
      console.log(
        `next Jito leader in ${slots} slots (~${Math.round(slots * 0.4)}s)`,
      );
      await sleep(Math.min(slots * 400, 4_000));
    }
  };

  for (let round = 1; Date.now() < deadline; round += 1) {
    if (
      await bundleLandedOnChain(
        connection,
        [...pending.values()].flat(),
        hasLanded,
      )
    ) {
      console.log(`Bundle landed after ${attempt} submissions`);
      const landed = [...pending.values()].at(-1);
      if (landed) {
        reportSignatures(landed);
      }
      return;
    }

    await waitForJitoLeader();

    const gateWait = nextJitoCallAt - Date.now();
    if (gateWait > 0) {
      await sleep(gateWait);
    }

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const signed = signAll(blockhash);
    const signatures = signed.map(signatureOf);

    attempt += 1;
    console.log(
      `Round ${round}: blockhash ${blockhash}, sending ${signed.length} txs to ${JITO_BLOCK_ENGINE_URL}`,
    );

    const sent = await paced("sendBundle", () => httpSendBundle(signed));
    if (!sent.ok) {
      if (isAlreadyProcessedError(sent.error)) {
        console.log(
          `  ${JITO_BLOCK_ENGINE_URL} reports the bundle already processed`,
        );
        if (await bundleLandedOnChain(connection, signatures, hasLanded)) {
          reportSignatures(signatures);
          return;
        }
        continue;
      }
      if (isExpiredBlockhashError(sent.error)) {
        console.log(
          `  sendBundle: expired blockhash, waiting for the next Jito leader`,
        );
        continue;
      }
      if (retryAfterMs(sent.error) === null) {
        console.log(`  sendBundle failed: ${sent.error.message}`);
      }
      continue;
    }

    pending.set(sent.value, signatures);
    console.log(`  submission ${attempt}: ${sent.value}`);

    const watchUntil = Date.now() + LANDING_POLL_MS;
    while (Date.now() < watchUntil && Date.now() < deadline) {
      if (await bundleLandedOnChain(connection, signatures, hasLanded)) {
        console.log(`Bundle landed after ${attempt} submissions`);
        reportSignatures(signatures);
        return;
      }
      await sleep(400);
    }

    const statuses = await paced("getInflightBundleStatuses", () =>
      fetchInflightStatuses([sent.value]),
    );
    if (statuses.ok) {
      for (const status of statuses.value) {
        console.log(
          `  bundle ${status.bundle_id.slice(0, 8)}…: ${status.status}${status.landed_slot ? ` in slot ${status.landed_slot}` : ""}`,
        );
        if (status.status === "Landed") {
          console.log(`Bundle landed after ${attempt} submissions`);
          reportSignatures(signatures);
          return;
        }
      }
    }
  }

  throw new Error(
    `Bundle did not land within ${SUBMIT_DEADLINE_MS}ms; raise JITO_TIP_LAMPORTS (currently ${JITO_TIP_LAMPORTS})`,
  );
}

async function simulateForAccount(
  connection: Connection,
  payer: Keypair,
  instructions: Transaction["instructions"],
  address: PublicKey,
): Promise<AccountInfo<Buffer> | null> {
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message();

  const simulation = await connection.simulateTransaction(
    new VersionedTransaction(message),
    {
      commitment: "confirmed",
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: [address.toBase58()] },
    },
  );

  if (simulation.value.err) {
    console.error(simulation.value.logs?.join("\n"));
    throw new Error(
      `Simulation failed: ${JSON.stringify(simulation.value.err)}`,
    );
  }

  const account = simulation.value.accounts?.[0];
  if (!account) {
    return null;
  }
  const [data] = account.data;
  if (typeof data !== "string") {
    throw new Error("Simulated account data was not returned as base64");
  }
  return {
    data: Buffer.from(data, "base64"),
    executable: account.executable,
    lamports: account.lamports,
    owner: new PublicKey(account.owner),
    rentEpoch: account.rentEpoch ?? 0,
  };
}

function formatTokenAmount(amount: BN, decimals: number): string {
  const raw = amount.toString().padStart(decimals + 1, "0");
  const whole = raw.slice(0, raw.length - decimals);
  const fraction = raw.slice(raw.length - decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function tokenAccountAmount(
  address: PublicKey,
  info: AccountInfo<Buffer> | null,
): BN {
  if (!info) {
    return new BN(0);
  }
  return new BN(unpackAccount(address, info, info.owner).amount.toString());
}

function withComputeUnitLimit(
  transaction: Transaction,
  units: number,
): Transaction {
  const withBudget = new Transaction();
  withBudget.add(ComputeBudgetProgram.setComputeUnitLimit({ units }));
  withBudget.add(...transaction.instructions);
  return withBudget;
}

function transactionSize(transaction: Transaction): number {
  return transaction.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  }).length;
}

function uiPriceOfBin(
  binId: number,
  binStep: number,
  baseDecimals: number,
  quoteDecimals: number,
): number {
  return Dlmm.getPriceOfBinByBinId(binId, binStep)
    .div(10 ** (quoteDecimals - baseDecimals))
    .toNumber();
}

async function resolveSolUsdPrice(connection: Connection): Promise<number> {
  const override = process.env.SOL_USD_PRICE;
  if (override) {
    const price = Number(override);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`Invalid SOL_USD_PRICE: ${override}`);
    }
    console.log(`SOL/USD from SOL_USD_PRICE env: ${price}`);
    return price;
  }

  const program = Dlmm.createProgram(connection);
  const pair = await program.account.lbPair.fetch(SOL_USDC_PAIR);
  if (
    !pair.tokenXMint.equals(NATIVE_MINT) ||
    !pair.tokenYMint.equals(USDC_MINT)
  ) {
    throw new Error(
      `${SOL_USDC_PAIR.toBase58()} is not a SOL/USDC pair with SOL as token X`,
    );
  }

  const price = uiPriceOfBin(pair.activeId, pair.binStep, 9, 6);
  console.log(
    `SOL/USD from DLMM pair ${SOL_USDC_PAIR.toBase58()} (bin ${pair.activeId}): ${price.toFixed(4)}`,
  );
  return price;
}

async function createAcf() {
  const rpc = loadRpcConfig();
  const connection = new Connection(rpc.mainnet, "confirmed");

  const wallet = loadKeypair(KEYPAIR_FILE);
  console.log(`Using wallet: ${wallet.publicKey.toString()}`);

  const dbcClient = new DynamicBondingCurveClient(connection, "confirmed");

  const poolAccount = await dbcClient.state.getPoolByBaseMint(BASE_MINT);
  if (!poolAccount) {
    throw new Error(
      `DBC pool not found for base mint: ${BASE_MINT.toString()}`,
    );
  }
  const dbcPool = poolAccount.publicKey;
  const dbcPoolState = poolAccount.account.poolState;
  console.log(`DBC pool: ${dbcPool.toString()}`);

  const dbcConfig = dbcPoolState.config;
  const poolConfigState = await dbcClient.state.getPoolConfig(dbcConfig);
  if (!poolConfigState) {
    throw new Error(`DBC pool config not found: ${dbcConfig.toString()}`);
  }
  if (!poolConfigState.quoteMint.equals(QUOTE_MINT)) {
    throw new Error(
      `DBC quote mint ${poolConfigState.quoteMint.toString()} does not match ${QUOTE_MINT.toString()}`,
    );
  }
  if (!dbcPoolState.isMigrated) {
    throw new Error(
      "DBC pool has not migrated yet, leftover is not withdrawable",
    );
  }
  if (dbcPoolState.isWithdrawLeftover) {
    throw new Error("Leftover has already been withdrawn from this DBC pool");
  }
  if (!poolConfigState.leftoverReceiver.equals(wallet.publicKey)) {
    throw new Error(
      `Leftover receiver is ${poolConfigState.leftoverReceiver.toString()}, not the loaded wallet`,
    );
  }

  const baseMintAccount = await connection.getAccountInfo(BASE_MINT);
  const quoteMintAccount = await connection.getAccountInfo(QUOTE_MINT);
  if (!baseMintAccount || !quoteMintAccount) {
    throw new Error("Failed to fetch base or quote mint account");
  }
  const baseMintState = unpackMint(
    BASE_MINT,
    baseMintAccount,
    baseMintAccount.owner,
  );
  const quoteMintState = unpackMint(
    QUOTE_MINT,
    quoteMintAccount,
    quoteMintAccount.owner,
  );
  const baseDecimals = baseMintState.decimals;
  const quoteDecimals = quoteMintState.decimals;
  const totalSupplyUi = Number(baseMintState.supply) / 10 ** baseDecimals;
  console.log(
    `Base mint: ${BASE_MINT.toString()} (${baseDecimals} decimals, supply ${totalSupplyUi})`,
  );

  const withdrawLeftoverTx = withComputeUnitLimit(
    await dbcClient.migration.withdrawLeftover({
      payer: wallet.publicKey,
      pool: dbcPool,
    }),
    COMPUTE_UNIT_LIMITS.withdrawLeftover,
  );

  const receiverAta = getAssociatedTokenAddressSync(
    BASE_MINT,
    wallet.publicKey,
    true,
    baseMintAccount.owner,
  );
  const beforeAmount = tokenAccountAmount(
    receiverAta,
    await connection.getAccountInfo(receiverAta),
  );
  const afterAmount = tokenAccountAmount(
    receiverAta,
    await simulateForAccount(
      connection,
      wallet,
      withdrawLeftoverTx.instructions,
      receiverAta,
    ),
  );
  const leftoverAmount = afterAmount.sub(beforeAmount);
  if (leftoverAmount.lten(0)) {
    throw new Error("Simulated withdraw leftover moved no tokens");
  }
  console.log(
    `Leftover to withdraw: ${leftoverAmount.toString()} raw (${formatTokenAmount(leftoverAmount, baseDecimals)} tokens)`,
  );

  const sellAmount = leftoverAmount.muln(SELL_BPS_OF_LEFTOVER).divn(10_000);
  console.log(
    `Amount for the sell wall: ${sellAmount.toString()} raw (${SELL_BPS_OF_LEFTOVER / 100}% of leftover)`,
  );

  const presets = await Dlmm.getAllPresetParameters(connection);
  const matchingPresets = presets.presetParameter2.filter((preset) => {
    const { binStep, baseFactor, baseFeePowerFactor } = preset.account;
    const feeNumerator = baseFactor * binStep * 10 * 10 ** baseFeePowerFactor;
    return (
      binStep === PRESET_FILTER.binStep &&
      feeNumerator === PRESET_FILTER.baseFeeBps * 100_000 &&
      preset.account.collectFeeMode === PRESET_FILTER.collectFeeMode &&
      preset.account.concreteFunctionType === PRESET_FILTER.concreteFunctionType
    );
  });
  if (matchingPresets.length === 0) {
    throw new Error(
      `No preset parameter with binStep=${PRESET_FILTER.binStep}, baseFee=${PRESET_FILTER.baseFeeBps}bps, collectFeeMode=${PRESET_FILTER.collectFeeMode}, concreteFunctionType=${PRESET_FILTER.concreteFunctionType}`,
    );
  }
  const [preset] = matchingPresets;
  if (!preset) {
    throw new Error("Preset parameter lookup returned an empty entry");
  }
  if (matchingPresets.length > 1) {
    console.log(
      `${matchingPresets.length} presets matched, using the first: ${matchingPresets
        .map((p) => p.publicKey.toString())
        .join(", ")}`,
    );
  }
  const binStep = preset.account.binStep;
  console.log(
    `Preset parameter: ${preset.publicKey.toString()} (index ${preset.account.index}, binStep ${binStep}, baseFactor ${preset.account.baseFactor}, collectFeeMode ${preset.account.collectFeeMode}, concreteFunctionType ${preset.account.concreteFunctionType})`,
  );

  const solPerFdvUnit =
    FDV_RANGE.denomination === "SOL"
      ? 1
      : 1 / (await resolveSolUsdPrice(connection));
  const lowerPriceSol = (FDV_RANGE.lower * solPerFdvUnit) / totalSupplyUi;
  const upperPriceSol = (FDV_RANGE.upper * solPerFdvUnit) / totalSupplyUi;

  const lowerBinId = Dlmm.getBinIdFromPrice(
    Dlmm.getPricePerLamport(baseDecimals, quoteDecimals, lowerPriceSol),
    binStep,
    false,
  );
  const upperBinId = Dlmm.getBinIdFromPrice(
    Dlmm.getPricePerLamport(baseDecimals, quoteDecimals, upperPriceSol),
    binStep,
    true,
  );
  if (upperBinId < lowerBinId) {
    throw new Error(
      `FDV range is narrower than one ${binStep}bps bin (bins ${lowerBinId}..${upperBinId})`,
    );
  }
  for (const binId of [lowerBinId, upperBinId]) {
    if (Math.abs(binId) * binStep > Dlmm.MAX_BIN_ID_PER_BIN_STEP) {
      throw new Error(`Bin ${binId} is out of range for bin step ${binStep}`);
    }
  }

  const activeId = lowerBinId + ACTIVE_BIN_OFFSET;
  console.log(
    `FDV ${FDV_RANGE.lower.toLocaleString()} -> ${FDV_RANGE.upper.toLocaleString()} ${FDV_RANGE.denomination}` +
      ` = ${lowerPriceSol.toExponential(6)} -> ${upperPriceSol.toExponential(6)} SOL/token` +
      ` = bins ${lowerBinId}..${upperBinId} (active bin ${activeId})`,
  );

  const program = Dlmm.createProgram(connection);
  const [lbPair] = Dlmm.deriveLbPairWithPresetParamWithIndexKey(
    preset.publicKey,
    BASE_MINT,
    QUOTE_MINT,
    program.programId,
  );
  if (await connection.getAccountInfo(lbPair)) {
    throw new Error(`LB pair ${lbPair.toString()} already exists`);
  }
  console.log(`LB pair to create: ${lbPair.toString()}`);

  const createLbPairTx = withComputeUnitLimit(
    await Dlmm.createLbPair2(
      connection,
      wallet.publicKey,
      BASE_MINT,
      QUOTE_MINT,
      preset.publicKey,
      new BN(activeId),
    ),
    COMPUTE_UNIT_LIMITS.createLbPair,
  );

  const [reserveX] = Dlmm.deriveReserve(BASE_MINT, lbPair, program.programId);
  const [reserveY] = Dlmm.deriveReserve(QUOTE_MINT, lbPair, program.programId);
  const [baseTransferHookAccounts, quoteTransferHookAccounts] =
    await Promise.all([
      Dlmm.getExtraAccountMetasForTransferHook(
        connection,
        BASE_MINT,
        baseMintAccount,
      ),
      Dlmm.getExtraAccountMetasForTransferHook(
        connection,
        QUOTE_MINT,
        quoteMintAccount,
      ),
    ]);

  const pendingLbPair = {
    activeId,
    binStep,
    tokenXMint: BASE_MINT,
    tokenYMint: QUOTE_MINT,
    reserveX,
    reserveY,
  } as unknown as DlmmNs.LbPair;

  const dlmm = new Dlmm(
    lbPair,
    program,
    pendingLbPair,
    null,
    {
      publicKey: BASE_MINT,
      reserve: reserveX,
      amount: 0n,
      mint: baseMintState,
      owner: baseMintAccount.owner,
      transferHookAccountMetas: baseTransferHookAccounts,
    },
    {
      publicKey: QUOTE_MINT,
      reserve: reserveY,
      amount: 0n,
      mint: quoteMintState,
      owner: quoteMintAccount.owner,
      transferHookAccountMetas: quoteTransferHookAccounts,
    },
    [null, null],
    {} as DlmmNs.Clock,
  );

  let stride = 1;
  let placeLimitOrderTx: Transaction | undefined;
  let orderBins: { id: number; amount: BN }[] = [];
  const limitOrder = Keypair.generate();
  const { blockhash: measurementBlockhash } =
    await connection.getLatestBlockhash("confirmed");

  for (; stride <= upperBinId - lowerBinId + 1; stride++) {
    const binIds: number[] = [];
    for (let binId = lowerBinId; binId <= upperBinId; binId += stride) {
      binIds.push(binId);
    }
    if (binIds.length > Dlmm.MAX_BIN_PER_LIMIT_ORDER.toNumber()) {
      continue;
    }

    const perBin = sellAmount.divn(binIds.length);
    if (perBin.isZero()) {
      throw new Error(
        "Sell amount is too small to spread across the bin range",
      );
    }
    const bins = binIds.map((id, index) => ({
      id,
      amount:
        index === 0
          ? perBin.add(sellAmount.sub(perBin.muln(binIds.length)))
          : perBin,
    }));

    const candidate = withComputeUnitLimit(
      await dlmm.placeLimitOrder({
        owner: wallet.publicKey,
        payer: wallet.publicKey,
        sender: wallet.publicKey,
        limitOrder: limitOrder.publicKey,
        params: { isAskSide: true, relativeBin: null, bins },
      }),
      COMPUTE_UNIT_LIMITS.placeLimitOrder,
    );
    candidate.feePayer = wallet.publicKey;
    candidate.recentBlockhash = measurementBlockhash;

    const size = transactionSize(candidate);
    console.log(
      `Limit order with ${bins.length} bins (every ${stride} bin${stride === 1 ? "" : "s"}) serialises to ${size} bytes`,
    );
    if (size <= MAX_TX_SIZE) {
      placeLimitOrderTx = candidate;
      orderBins = bins;
      break;
    }
  }

  if (!placeLimitOrderTx) {
    throw new Error("Could not fit the limit order into a single transaction");
  }

  console.log(`Limit order account: ${limitOrder.publicKey.toString()}`);
  for (const bin of orderBins) {
    const price = uiPriceOfBin(bin.id, binStep, baseDecimals, quoteDecimals);
    const fdv = (price * totalSupplyUi) / solPerFdvUnit;
    console.log(
      `  bin ${bin.id}: ${formatTokenAmount(bin.amount, baseDecimals)} tokens @ ${price.toExponential(6)} SOL (FDV ${Math.round(fdv).toLocaleString()} ${FDV_RANGE.denomination})`,
    );
  }

  const tipTx = withComputeUnitLimit(
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: JITO_TIP_ACCOUNT,
        lamports: JITO_TIP_LAMPORTS,
      }),
    ),
    COMPUTE_UNIT_LIMITS.tip,
  );
  console.log(
    `Tip: ${JITO_TIP_LAMPORTS} lamports to ${JITO_TIP_ACCOUNT.toString()}`,
  );

  const transactions = [
    withdrawLeftoverTx,
    createLbPairTx,
    placeLimitOrderTx,
    tipTx,
  ];
  const labels = [
    "withdrawLeftover",
    "createLbPair2",
    "placeLimitOrder",
    "tip",
  ];
  transactions.forEach((transaction, index) => {
    transaction.feePayer = wallet.publicKey;
    transaction.recentBlockhash = measurementBlockhash;
    const size = transactionSize(transaction);
    if (size > MAX_TX_SIZE) {
      throw new Error(
        `tx${index + 1} ${labels[index]} is ${size} bytes, over the ${MAX_TX_SIZE} byte limit`,
      );
    }
  });

  const signAll = (blockhash: string): VersionedTransaction[] => [
    compileAndSign(withdrawLeftoverTx, blockhash, [wallet]),
    compileAndSign(createLbPairTx, blockhash, [wallet]),
    compileAndSign(placeLimitOrderTx, blockhash, [wallet, limitOrder]),
    compileAndSign(tipTx, blockhash, [wallet]),
  ];

  if (DRY_RUN) {
    const signed = signAll(
      (await connection.getLatestBlockhash("confirmed")).blockhash,
    );
    console.log("Simulating each transaction in bundle order...");
    await simulateEachTransaction(connection.rpcEndpoint, signed, labels);
    console.log("DRY_RUN=1, not sending the bundle");
    return;
  }

  await submitBundleUntilLanded(
    connection,
    labels,
    signAll,
    async () => (await connection.getAccountInfo(lbPair)) !== null,
  );

  console.log(`LB pair: ${lbPair.toString()}`);
  console.log(`Limit order: ${limitOrder.publicKey.toString()}`);
}

createAcf()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
