// 用已部署的测试网账户跑一次 MCP 付款。不重新部署，不写仓库里的 .env。
// 只加载代理密钥。当场记录写到 gitignore 的 testnet/mcp-live.json。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { S1_AMOUNT, S2_AMOUNT } from "../client/spendguard.mjs";
import { guardFromAgentEnv, loadEnvFile } from "./server.mjs";
import { payWithAgent, readStatus, verifyChain } from "./tools.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const livePath = join(root, "testnet", "mcp-live.json");

function assertLivePath(recordPath) {
  const normalized = String(recordPath || "").replaceAll("\\", "/");
  if (normalized.endsWith("/mcp-demo.json") || normalized === "mcp-demo.json") {
    throw new Error("不能写入已提交的 testnet/mcp-demo.json");
  }
}

async function ensureFeeAccount(server, publicKey) {
  try {
    await server.getAccount(publicKey);
    console.log("代理地址已有测试网手续费");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.toLowerCase().includes("not found")) throw error;
    await server.requestAirdrop(publicKey);
    console.log("已用 Friendbot 给代理地址申请测试网手续费");
  }
}

async function main() {
  const envPath = process.env.SPENDGUARD_ENV || join(root, ".env.agent-demo");
  const fileEnv = loadEnvFile(envPath);
  const priorPath = join(root, "testnet", "agent-demo.json");
  const prior = existsSync(priorPath) ? JSON.parse(readFileSync(priorPath, "utf8")) : null;
  if (prior) {
    if (fileEnv.ACCOUNT_CONTRACT_ID && fileEnv.ACCOUNT_CONTRACT_ID !== prior.account) {
      throw new Error("环境里的账户和 testnet/agent-demo.json 不一致");
    }
    fileEnv.TOKEN_CONTRACT_ID ||= prior.token;
    fileEnv.POLICY_CONTRACT_ID ||= prior.policy;
    fileEnv.ACCOUNT_CONTRACT_ID ||= prior.account;
    fileEnv.MERCHANT_A ||= prior.merchantA;
    fileEnv.MERCHANT_B ||= prior.merchantB;
    fileEnv.HINT_TX ||= prior.transactions?.deployAccount || "";
    fileEnv.STELLAR_NETWORK ||= prior.network || "testnet";
    fileEnv.STELLAR_RPC_URL ||= prior.rpc;
  }
  const { guard, merchants, hintTx } = guardFromAgentEnv(fileEnv);
  await ensureFeeAccount(guard.server, guard.agent.publicKey());

  const within = await payWithAgent(guard, {
    merchant: fileEnv.MERCHANT_A,
    amount: `${S1_AMOUNT}`,
    memo: "mcp-within-budget",
  });
  console.log(`限额内 ${within.outcome} ${within.decision} ${within.link}`);
  if (within.outcome !== "Allow" || within.decision !== 1) {
    throw new Error(`限额内付款没有被允许：${within.outcome}`);
  }

  const over = await payWithAgent(guard, {
    merchant: fileEnv.MERCHANT_A,
    amount: `${S2_AMOUNT}`,
    memo: "mcp-over-budget",
  });
  console.log(`超预算 ${over.outcome} ${over.decision} reason ${over.reason} ${over.link}`);
  if (over.outcome !== "Deny" || over.decision !== 2 || over.reason !== 5) {
    throw new Error(`超预算付款没有被拒绝：${over.outcome} ${over.reason}`);
  }

  const status = await readStatus(guard, merchants);
  const verified = await verifyChain(guard, hintTx);
  console.log(`重算通过。序号 ${verified.seq} 链头 ${verified.head}`);
  console.log(`今日已花 ${status.spentToday} 上限 ${status.dailyLimit}`);

  const record = {
    network: "testnet",
    rpc: guard.rpcUrl,
    note: "本地 stdio MCP。只加载代理密钥，沿用已部署账户，没有重新部署。报价号只在工具参数里，不上链。模型不能绕过链上策略。",
    token: guard.tokenId,
    policy: guard.policyId,
    account: guard.accountId,
    merchantA: fileEnv.MERCHANT_A,
    merchantB: fileEnv.MERCHANT_B,
    tools: ["spendguard_pay", "spendguard_status", "spendguard_verify"],
    auditHead: verified.head,
    auditSeq: verified.seq,
    recompute: verified.pass ? "pass" : "fail",
    transactions: {
      deployAccount: hintTx,
      withinBudget: within.hash,
      overBudget: over.hash,
    },
    payments: [within, over],
    status,
  };
  assertLivePath(livePath);
  mkdirSync(dirname(livePath), { recursive: true });
  writeFileSync(livePath, `${JSON.stringify(record, null, 2)}\n`);
  console.log("记录写在 testnet/mcp-live.json");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
