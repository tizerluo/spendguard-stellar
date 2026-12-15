// 从代理演示的环境文件生成 MCP 用的 .env.mcp。
// 只写入代理密钥和合约号。不写入所有者密钥或费用密钥，也不改 .env。

import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Keypair } from "@stellar/stellar-sdk";
import { Server } from "@stellar/stellar-sdk/rpc";

import { RPC_URL } from "../client/spendguard.mjs";
import { assertTestnet } from "../scripts/network.mjs";
import { loadEnvFile } from "./server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED = ["AGENT_SECRET", "TOKEN_CONTRACT_ID", "POLICY_CONTRACT_ID", "ACCOUNT_CONTRACT_ID"];

/** 拼出 .env.mcp 的正文。不包含 OWNER_SECRET 和 FEE_SECRET。 */
export function renderMcpEnv(source) {
  for (const key of REQUIRED) {
    if (!source[key]) throw new Error(`缺少 ${key}`);
  }
  const network = source.STELLAR_NETWORK || "testnet";
  const rpcUrl = source.STELLAR_RPC_URL || RPC_URL;
  const refused = assertTestnet({ networkName: network, rpcUrl });
  if (refused) throw new Error(refused);
  const lines = [
    `STELLAR_NETWORK=${network}`,
    `STELLAR_RPC_URL=${rpcUrl}`,
    `AGENT_SECRET=${source.AGENT_SECRET}`,
    `TOKEN_CONTRACT_ID=${source.TOKEN_CONTRACT_ID}`,
    `POLICY_CONTRACT_ID=${source.POLICY_CONTRACT_ID}`,
    `ACCOUNT_CONTRACT_ID=${source.ACCOUNT_CONTRACT_ID}`,
  ];
  if (source.MERCHANT_A) lines.push(`MERCHANT_A=${source.MERCHANT_A}`);
  if (source.MERCHANT_B) lines.push(`MERCHANT_B=${source.MERCHANT_B}`);
  if (source.HINT_TX) lines.push(`HINT_TX=${source.HINT_TX}`);
  return `${lines.join("\n")}\n`;
}

/** 代理地址没有测试网账户时才向 Friendbot 申请。已有账户则不动。 */
export async function fundAgentAddress(server, publicKey) {
  try {
    await server.getAccount(publicKey);
    return "funded";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.toLowerCase().includes("not found")) throw error;
    await server.requestAirdrop(publicKey);
    return "airdrop";
  }
}

/**
 * 把代理密钥和三个合约号写到目标文件，并保证代理地址能付手续费。
 * fund 接收代理公钥。调用方不能把这段内容打到日志里。
 */
export async function prepareMcpEnv({ source, destPath, fund }) {
  if (basename(destPath) === ".env") throw new Error("不能写入 .env");
  const text = renderMcpEnv(source);
  writeFileSync(destPath, text, { mode: 0o600 });
  const agent = Keypair.fromSecret(source.AGENT_SECRET);
  const fee = await fund(agent.publicKey());
  return { fee };
}

async function main() {
  const source = loadEnvFile(join(root, ".env.agent-demo"));
  const destPath = join(root, ".env.mcp");
  const rpc = new Server(source.STELLAR_RPC_URL || RPC_URL);
  const { fee } = await prepareMcpEnv({
    source,
    destPath,
    fund: (publicKey) => fundAgentAddress(rpc, publicKey),
  });
  console.log(fee === "funded" ? "代理地址已有测试网手续费" : "已向 Friendbot 申请测试网手续费");
  console.log("已写入 .env.mcp");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
