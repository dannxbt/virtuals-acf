import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import "dotenv/config";

export interface RpcConfig {
  mainnet: string;
  devnet: string;
}

export function loadKeypair(filename: string): Keypair {
  const baseDir = process.env.METEORA_UTILS_PATH ?? process.cwd();
  const filePath = path.isAbsolute(filename)
    ? filename
    : path.resolve(baseDir, filename);
  const keypairData = JSON.parse(
    fs.readFileSync(filePath, "utf-8"),
  ) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(keypairData));
}

export function loadRpcConfig(
  filePath: string = path.resolve(
    process.env.METEORA_UTILS_PATH ?? process.cwd(),
    "rpc.json",
  ),
): RpcConfig {
  const rpcUrl = process.env.MAINNET_RPC;
  if (rpcUrl) {
    return {
      mainnet: rpcUrl,
      devnet: process.env.DEVNET_RPC ?? rpcUrl,
    };
  }

  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as RpcConfig;
}
