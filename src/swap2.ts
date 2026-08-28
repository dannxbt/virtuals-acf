import {
  Connection,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  convertToLamports,
  DynamicBondingCurveClient,
  getCurrentPoint,
  SwapMode,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import { loadKeypair, loadRpcConfig } from "./utils/common";

async function swapPartialFill() {
  const rpc = loadRpcConfig();

  const wallet = loadKeypair("keypair1.json");
  console.log(`Using wallet: ${wallet.publicKey.toString()}`);

  const payer = loadKeypair("keypair1.json");
  const connection = new Connection(rpc.mainnet, "confirmed");

  // Set baseMint according to prompt instruction
  const baseMint = new PublicKey(
    "aoTKJQaySWnKwBABtmgHcJcFZQ43GdAbvCGRhZs6b8o",
  );
  console.log(`Using baseMint: ${baseMint.toString()}`);

  try {
    const client = new DynamicBondingCurveClient(connection, "confirmed");

    // Get pools by baseMint
    const pool = await client.state.getPoolByBaseMint(baseMint);
    const poolState = pool;
    if (!poolState) {
      throw new Error(`No pool found for baseMint: ${baseMint.toString()}`);
    }

    const poolAddress = poolState.publicKey;
    console.log(`Using pool: ${poolAddress.toString()}`);

    // Now get poolConfigState from the poolState
    const configAddress = poolState.account.poolState.config;
    const poolConfigState = await client.state.getPoolConfig(configAddress);
    if (!poolConfigState) {
      throw new Error(`Pool config not found: ${configAddress.toString()}`);
    }

    console.log(`Using config: ${configAddress.toString()}`);

    const quoteDecimals = poolConfigState.quoteMint.equals(NATIVE_MINT)
      ? 9
      : poolConfigState.tokenDecimal;
    const amountIn = convertToLamports(0.2, quoteDecimals);
    console.log(`Partial fill amountIn (0.2 quote tokens): ${amountIn.toString()}`);

    const currentPoint = await getCurrentPoint(
      connection,
      poolConfigState.activationType,
    );

    const quote = client.pool.swapQuote2({
      virtualPool: poolState.account,
      config: poolConfigState,
      swapBaseForQuote: false,
      amountIn,
      slippageBps: 0,
      hasReferral: false,
      currentPoint,
      swapMode: SwapMode.PartialFill,
      eligibleForFirstSwapWithMinFee: false,
    });

    if (!quote.minimumAmountOut) {
      throw new Error("Quote is missing minimumAmountOut for PartialFill");
    }

    console.log("Swap Quote:", {
      includedFeeInputAmount: quote.includedFeeInputAmount.toString(),
      excludedFeeInputAmount: quote.excludedFeeInputAmount.toString(),
      amountLeft: quote.amountLeft.toString(),
      outputAmount: quote.outputAmount.toString(),
      nextSqrtPrice: quote.nextSqrtPrice.toString(),
      tradingFee: quote.tradingFee.toString(),
      protocolFee: quote.protocolFee.toString(),
      referralFee: quote.referralFee.toString(),
      minimumAmountOut: quote.minimumAmountOut.toString(),
      maximumAmountIn: quote.maximumAmountIn?.toString(),
    });

    const swapTransaction = await client.pool.swap2({
      amountIn,
      minimumAmountOut: quote.minimumAmountOut,
      swapMode: SwapMode.PartialFill,
      swapBaseForQuote: false,
      owner: wallet.publicKey,
      pool: poolAddress,
      referralTokenAccount: null,
      payer: payer.publicKey,
    });

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    swapTransaction.recentBlockhash = blockhash;
    swapTransaction.feePayer = payer.publicKey;

    const swapSignature = await sendAndConfirmTransaction(
      connection,
      swapTransaction,
      [wallet, payer],
      { commitment: "confirmed" },
    );

    console.log(`Swap executed: https://solscan.io/tx/${swapSignature}`);
  } catch (error) {
    console.error("Failed to execute swap:", error);
  }
}

swapPartialFill()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
