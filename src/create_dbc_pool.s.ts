import {
  Connection,
  Keypair,
  PublicKey,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  deriveDbcPoolAddress,
  DynamicBondingCurveClient,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { loadKeypair, loadRpcConfig } from "./utils/common";

async function createPool() {
  const rpc = loadRpcConfig();

  const payer = loadKeypair("keypair1.json");
  console.log(`Payer wallet: ${payer.publicKey.toString()}`);

  const poolCreator = loadKeypair("keypair1.json");
  console.log(`Pool creator wallet: ${poolCreator.publicKey.toString()}`);

  const connection = new Connection(rpc.mainnet, "confirmed");

  const configAddress = new PublicKey(
    "4gsC9jrsVuaU5ofsAHEc2jHspHZeAWrfkxejWX9vPvTo",
  );
  console.log(`Using config: ${configAddress.toString()}`);

  try {
    const baseMint = Keypair.generate();
    console.log(`Generated base mint: ${baseMint.publicKey.toString()}`);

    const pool = deriveDbcPoolAddress(
      NATIVE_MINT,
      baseMint.publicKey,
      configAddress,
    );
    console.log(`Pool address: ${pool.toString()}`);

    const client = new DynamicBondingCurveClient(connection, "confirmed");

    console.log("Creating pool transaction...");
    const transaction = await client.creator.createPool({
      baseMint: baseMint.publicKey,
      config: configAddress,
      name: "BUTTOCKS",
      symbol: "BUTTOCKS",
      uri: "https://ipfs.io/ipfs/Qmc5MwSR4PxHajhDGhvLUFN6sFy44EroewdNLhHfeRZLTt",
      payer: payer.publicKey,
      poolCreator: poolCreator.publicKey,
    });

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    transaction.recentBlockhash = blockhash;
    transaction.feePayer = payer.publicKey;

    const signature = await sendAndConfirmTransaction(
      connection,
      transaction,
      [payer, baseMint, poolCreator],
      { commitment: "confirmed" },
    );

    console.log("Pool created successfully!");
    console.log(`Transaction: https://solscan.io/tx/${signature}`);
    console.log(`Pool address: ${pool.toString()}`);
    console.log(`Base mint: ${baseMint.publicKey.toString()}`);
  } catch (error) {
    console.error("Failed to create pool:", error);
  }
}

createPool()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
