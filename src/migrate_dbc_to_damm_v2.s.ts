import {
  Connection,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  deriveBaseKeyForLocker,
  deriveDammV2PoolAddress,
  deriveEscrow,
  DynamicBondingCurveClient,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import BN from "bn.js";
import { loadKeypair, loadRpcConfig } from "./utils/common";

async function migrateToDammV2() {
  const rpc = loadRpcConfig();

  const wallet = loadKeypair("keypair1.json");
  console.log(`Using wallet: ${wallet.publicKey.toString()}`);

  const connection = new Connection(rpc.mainnet, "confirmed");

  const baseMint = new PublicKey(
    "aoTKJQaySWnKwBABtmgHcJcFZQ43GdAbvCGRhZs6b8o",
  );
  console.log(`Base mint: ${baseMint.toString()}`);

  try {
    const client = new DynamicBondingCurveClient(connection, "confirmed");

    const poolAccount = await client.state.getPoolByBaseMint(baseMint);
    if (!poolAccount) {
      throw new Error(`Pool not found for base mint: ${baseMint.toString()}`);
    }

    const poolAddress = poolAccount.publicKey;
    const virtualPoolState = poolAccount.account;
    const config = virtualPoolState.poolState.config;
    console.log(`Using pool: ${poolAddress.toString()}`);
    console.log(`Using config: ${config.toString()}`);

    const poolConfigState = await client.state.getPoolConfig(config);
    if (!poolConfigState) {
      throw new Error(`Pool config not found: ${config.toString()}`);
    }

    if (
      virtualPoolState.poolState.quoteReserve.lt(
        poolConfigState.migrationQuoteThreshold,
      )
    ) {
      throw new Error(
        "Pool quote reserve is less than migration quote threshold",
      );
    }

    if (
      poolConfigState.lockedVestingConfig.amountPerPeriod.gt(new BN(0)) ||
      poolConfigState.lockedVestingConfig.cliffUnlockAmount.gt(new BN(0))
    ) {
      const base = deriveBaseKeyForLocker(poolAddress);
      const escrow = deriveEscrow(base);
      const escrowAccount = await connection.getAccountInfo(escrow);

      if (!escrowAccount) {
        console.log("Locker not found, creating locker...");
        const createLockerTx = await client.migration.createLocker({
          pool: poolAddress,
          payer: wallet.publicKey,
        });

        const { blockhash: lockerBlockhash } =
          await connection.getLatestBlockhash("confirmed");
        createLockerTx.recentBlockhash = lockerBlockhash;
        createLockerTx.feePayer = wallet.publicKey;

        const lockerSignature = await sendAndConfirmTransaction(
          connection,
          createLockerTx,
          [wallet],
          { commitment: "confirmed" },
        );

        console.log("Locker created successfully!");
        console.log(`Transaction: https://solscan.io/tx/${lockerSignature}`);
      } else {
        console.log("Locker already exists, skipping creation");
      }
    } else {
      console.log("No locked vesting found, skipping locker creation");
    }

    const dammConfig =
      DAMM_V2_MIGRATION_FEE_ADDRESS[poolConfigState.migrationFeeOption];
    if (!dammConfig) {
      throw new Error(
        `No DAMM v2 migration fee address for option ${poolConfigState.migrationFeeOption}`,
      );
    }

    if (!virtualPoolState.poolState.isMigrated) {
      console.log("Migrating to DAMM V2...");
      const migrateTx = await client.migration.migrateToDammV2({
        payer: wallet.publicKey,
        pool: poolAddress,
        dammConfig,
      });

      const { blockhash: migrateBlockhash } =
        await connection.getLatestBlockhash("confirmed");
      migrateTx.transaction.recentBlockhash = migrateBlockhash;
      migrateTx.transaction.feePayer = wallet.publicKey;

      const migrateSignature = await sendAndConfirmTransaction(
        connection,
        migrateTx.transaction,
        [
          wallet,
          migrateTx.firstPositionNftKeypair,
          migrateTx.secondPositionNftKeypair,
        ],
        { commitment: "confirmed" },
      );

      const dammV2Pool = deriveDammV2PoolAddress(
        dammConfig,
        baseMint,
        poolConfigState.quoteMint,
      );

      console.log("Migration to DAMM V2 completed successfully!");
      console.log(`Transaction: https://solscan.io/tx/${migrateSignature}`);
      console.log(`DAMM v2 pool: ${dammV2Pool.toString()}`);
    } else {
      console.log("Pool already migrated to DAMM V2");
    }
  } catch (error) {
    console.error("Failed to migrate to DAMM V2:", error);
  }
}

migrateToDammV2()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
