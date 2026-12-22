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

const COMMITTED = [
  "agent-demo.json",
  "mcp-demo.json",
  "day19-page.json",
  "day18-results.json",
  "day16-results.json",
  "rehearsal-page.json",
];

function assertLivePath(recordPath) {
  const normalized = String(recordPath || "").replaceAll("\\", "/");
  const name = normalized.split("/").pop();
  if (COMMITTED.includes(name)) {
    throw new Error(`不能写入已提交的 testnet/${name}`);
  }
}

function readJson(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * 环境文件的顺序：显式指定，然后是当前的 .env.mcp，再然后是最新的代理演示环境。
 * 不拿已提交的 testnet/agent-demo.json 去否定一份更新的本地环境。
 */
export function chooseEnvPath(rootDir, processEnv = process.env, exists = existsSync) {
  if (processEnv.SPENDGUARD_ENV) return processEnv.SPENDGUARD_ENV;
  const mcpEnv = join(rootDir, ".env.mcp");
  if (exists(mcpEnv)) return mcpEnv;
  return join(rootDir, ".env.agent-demo");
}

/**
 * 部署交易哈希用来收窄重算窗口。
 * 只采用账户号与当前环境相同的记录，优先 gitignore 的实时文件。
 */
export function hintForAccount(accountId, records) {
  for (const record of records) {
    if (!record || record.account !== accountId) continue;
    const hint = record.transactions?.deployAccount || record.deployAccount || "";
    if (hint) return hint;
  }
  return "";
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
  const envPath = chooseEnvPath(root);
  const fileEnv = loadEnvFile(envPath);
  const accountId = fileEnv.ACCOUNT_CONTRACT_ID || "";
  // 实时文件在前。账户对不上的旧记录不会被拿来当这次的部署哈希。
  const hint = fileEnv.HINT_TX || hintForAccount(accountId, [
    readJson(join(root, "testnet", "agent-live.json")),
    readJson(join(root, "testnet", "mcp-live.json")),
    readJson(join(root, "testnet", "agent-demo.json")),
  ]);
  fileEnv.HINT_TX ||= hint;
  fileEnv.STELLAR_NETWORK ||= "testnet";
  const { guard, merchants, hintTx } = guardFromAgentEnv(fileEnv);
  await ensureFeeAccount(guard.server, guard.agent.publicKey());

  const before = await readStatus(guard, merchants);
  console.log(`状态 今日已花 ${before.spentToday} 上限 ${before.dailyLimit} 链头 ${before.chainHead}`);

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
