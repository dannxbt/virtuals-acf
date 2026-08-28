import {
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  buildCurve,
  DynamicBondingCurveClient,
  ActivationType,
  CollectFeeMode,
  BaseFeeMode,
  MigratedCollectFeeMode,
  MigrationFeeOption,
  MigrationOption,
  TokenDecimal,
  TokenType,
  TokenAuthorityOption,
  DammV2DynamicFeeMode,
  DammV2BaseFeeMode,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import { loadKeypair, loadRpcConfig } from "./utils/common";

async function buildCurveAndCreateConfig() {
  const rpc = loadRpcConfig();

  const wallet = loadKeypair("keypair1.json");
  console.log(`Using wallet: ${wallet.publicKey.toString()}`);

  const connection = new Connection(rpc.mainnet, "confirmed");

  const config = Keypair.generate();
  console.log(`Config account: ${config.publicKey.toString()}`);

  const feeClaimer = new PublicKey(
    "Dc85YcHkAWs62ndssWcGN5V4xYaQzPzgUDiRGtvnZas6",
  );

  const leftoverReceiver = new PublicKey(
    "Dc85YcHkAWs62ndssWcGN5V4xYaQzPzgUDiRGtvnZas6",
  );

  const curveConfig = buildCurve({
    token: {
      tokenType: TokenType.Token2022,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: TokenDecimal.NINE,
      tokenAuthorityOption: TokenAuthorityOption.PartnerUpdateAuthority,
      totalTokenSupply: 1_000_000_000,
      leftover: 40_000_000,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: {
          startingFeeBps: 25,
          endingFeeBps: 25,
          numberOfPeriod: 0,
          totalDuration: 0,
        },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken,
      creatorTradingFeePercentage: 0,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: true,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.Customizable,
      migrationFee: {
        feePercentage: 0,
        creatorFeePercentage: 0,
      },
      migratedPoolFee: {
        collectFeeMode: MigratedCollectFeeMode.Compounding,
        dynamicFee: DammV2DynamicFeeMode.Enabled,
        poolFeeBps: 120,
        compoundingFeeBps: 2000,
        baseFeeMode: DammV2BaseFeeMode.FeeMarketCapSchedulerLinear,
        marketCapFeeSchedulerParams: {
          endingBaseFeeBps: 25,
          numberOfPeriod: 6666,
          priceMultiple: 6666,
          schedulerExpirationDuration: 3155695200, // 100 years in seconds
        },
      },
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: 100,
      // partnerLiquidityVestingInfoParams: {
      //     vestingPercentage: 30,
      //     bpsPerPeriod: 1000,
      //     cliffDurationFromMigrationTime: 86400,
      //     numberOfPeriods: 10,
      //     totalDuration: 100,
      // },
      creatorLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 0,
      // creatorLiquidityVestingInfoParams: {
      //     vestingPercentage: 15,
      //     bpsPerPeriod: 1,
      //     cliffDurationFromMigrationTime: 86400,
      //     numberOfPeriods: 10000,
      //     totalDuration: 333333,
      // },
    },
    lockedVesting: {
      totalLockedVestingAmount: 0,
      numberOfVestingPeriod: 0,
      cliffUnlockAmount: 0,
      totalVestingDuration: 0,
      cliffDurationFromMigrationTime: 0,
    },
    activationType: ActivationType.Timestamp,
    percentageSupplyOnMigration: 30,
    migrationQuoteThreshold: 0.1,
  });
  console.log(curveConfig.migrationQuoteThreshold.toString());
  console.log(curveConfig.sqrtStartPrice.toString());
  console.log(curveConfig);

  // getDynamicFeeParams will always return 20% of the baseFeeBps that u parse in
  // e.g. 600 bps will return a maximum dynamic fee of 120 bps (20% of 600 bps) aka 1.2%
  // const dynamicFeeParams = getDynamicFeeParams(600)
  // console.log(dynamicFeeParams)

  // const configParams = {
  //     ...curveConfig,
  //     poolFees: {
  //         ...curveConfig.poolFees,
  //         dynamicFee: dynamicFeeParams,
  //     },
  // }

  // console.log(configParams)

  try {
    const client = new DynamicBondingCurveClient(connection, "confirmed");

    const transaction = await client.partner.createConfig({
      config: config.publicKey,
      feeClaimer,
      leftoverReceiver,
      payer: wallet.publicKey,
      quoteMint: NATIVE_MINT,
      ...curveConfig,
    });

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    transaction.recentBlockhash = blockhash;
    transaction.feePayer = wallet.publicKey;

    transaction.partialSign(config);

    const signature = await sendAndConfirmTransaction(
      connection,
      transaction,
      [wallet, config],
      { commitment: "confirmed" },
    );

    console.log(`Config created successfully!`);
    console.log(`Transaction: https://solscan.io/tx/${signature}`);
    console.log(`Config address: ${config.publicKey.toString()}`);
  } catch (error) {
    console.error("Failed to create config:", error);
  }
}

buildCurveAndCreateConfig()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
