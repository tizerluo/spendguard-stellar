// 本地 stdio MCP。不监听端口，也不发布到注册表。
// 只从环境文件读取代理密钥。所有者密钥和费用密钥即使写在文件里也不加载。

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Keypair } from "@stellar/stellar-sdk";

import { RPC_URL, SpendGuard } from "../client/spendguard.mjs";
import { assertTestnet } from "../scripts/network.mjs";
import { registerSpendGuardTools } from "./tools.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadEnvFile(path) {
  if (!path || !existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return out;
}

/**
 * 用代理密钥同时付手续费和签 attempt。
 * 不读取 OWNER_SECRET 或 FEE_SECRET。
 */
export function guardFromAgentEnv(env) {
  const rpcUrl = env.STELLAR_RPC_URL || RPC_URL;
  const refused = assertTestnet({
    networkName: env.STELLAR_NETWORK || "testnet",
    rpcUrl,
  });
  if (refused) throw new Error(refused);
  if (!env.AGENT_SECRET) throw new Error("只加载代理密钥。缺少 AGENT_SECRET");
  if (!env.TOKEN_CONTRACT_ID || !env.POLICY_CONTRACT_ID || !env.ACCOUNT_CONTRACT_ID) {
    throw new Error("缺少代币、策略或账户合约号");
  }
  const agent = Keypair.fromSecret(env.AGENT_SECRET);
  const guard = new SpendGuard({
    rpcUrl,
    fee: agent,
    owner: null,
    agent,
    tokenId: env.TOKEN_CONTRACT_ID,
    policyId: env.POLICY_CONTRACT_ID,
    accountId: env.ACCOUNT_CONTRACT_ID,
  });
  const merchants = [env.MERCHANT_A, env.MERCHANT_B]
    .filter((address) => typeof address === "string" && address.length > 0)
    .map((address) => ({ address }));
  return { guard, merchants, hintTx: env.HINT_TX || "" };
}

export function createSpendGuardServer(context) {
  const server = new McpServer({ name: "spendguard-stellar", version: "0.1.0" });
  registerSpendGuardTools(server, context);
  return server;
}

async function main() {
  const envPath = process.env.SPENDGUARD_ENV || join(root, ".env.mcp");
  const context = guardFromAgentEnv(loadEnvFile(envPath));
  const server = createSpendGuardServer(context);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
