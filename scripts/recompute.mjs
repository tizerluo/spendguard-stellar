// 用 getEvents 重算已部署账户的 Decision 哈希链，并和 audit_head 比较。
// 传入结果文件时不需要 .env 里的密钥。不部署，不打印密钥。网络必须是测试网。

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { RPC_URL, SpendGuard } from "../client/spendguard.mjs";
import { assertTestnet } from "./network.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv(path) {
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

function loadRecord(recordPath) {
  if (!recordPath || !existsSync(recordPath)) return null;
  return JSON.parse(readFileSync(recordPath, "utf8"));
}

/** 从结果文件里挑一笔交易，用来把 getEvents 的起点放在部署附近。 */
export function hintedHash(record) {
  if (!record) return "";
  const s1 = Array.isArray(record.payments)
    ? record.payments.find((row) => row && row.scene === "s1")
    : null;
  return (
    record.transactions?.deployAccount ||
    record.deployAccount ||
    record.transactions?.s1Allow ||
    record.transactions?.withinBudget ||
    s1?.hash ||
    ""
  );
}

function hasSecrets(env) {
  return Boolean(env.FEE_SECRET && env.OWNER_SECRET && env.AGENT_SECRET);
}

/**
 * 决定这次重算用文件里的合约号，还是用 .env。
 * 文件里已经有三个合约号时，不要求密钥。
 */
export function planRecompute({ fileEnv = {}, record = null, processEnv = {} }) {
  const networkName = processEnv.STELLAR_NETWORK || fileEnv.STELLAR_NETWORK || record?.network || "testnet";
  const rpcUrl = processEnv.STELLAR_RPC_URL || fileEnv.STELLAR_RPC_URL || record?.rpc || RPC_URL;
  const refused = assertTestnet({ networkName, rpcUrl });
  if (refused) throw new Error(refused);
  const token = record?.token || fileEnv.TOKEN_CONTRACT_ID || "";
  const policy = record?.policy || fileEnv.POLICY_CONTRACT_ID || "";
  const account = record?.account || fileEnv.ACCOUNT_CONTRACT_ID || "";
  if (!token || !policy || !account) {
    throw new Error("缺少合约号。传入结果文件，或在 .env 里写好测试网合约号。");
  }
  const fromFile = Boolean(record?.token && record?.policy && record?.account);
  return {
    rpcUrl,
    token,
    policy,
    account,
    readOnly: fromFile && !hasSecrets(fileEnv),
    hinted: hintedHash(record),
  };
}

async function startLedger(guard, hinted) {
  if (hinted) {
    const tx = await guard.server.getTransaction(hinted);
    if (tx.ledger) return Math.max(1, tx.ledger - 20);
  }
  const latest = await guard.server.getLatestLedger();
  // 超过大约 5000 个账本时，测试网 getEvents 会返回空列表。
  return Math.max(1, latest.sequence - 1_000);
}

async function main() {
  const envPath = process.env.SPENDGUARD_ENV || join(root, ".env");
  const fileEnv = loadEnv(envPath);
  const record = loadRecord(process.argv[2]);
  const plan = planRecompute({ fileEnv, record, processEnv: process.env });
  const guard = plan.readOnly
    ? await SpendGuard.readOnly({
        rpcUrl: plan.rpcUrl,
        tokenId: plan.token,
        policyId: plan.policy,
        accountId: plan.account,
      })
    : SpendGuard.fromEnv({
        ...fileEnv,
        STELLAR_RPC_URL: plan.rpcUrl,
        TOKEN_CONTRACT_ID: plan.token,
        POLICY_CONTRACT_ID: plan.policy,
        ACCOUNT_CONTRACT_ID: plan.account,
      });
  const start = await startLedger(guard, plan.hinted);
  console.log(`从账本 ${start} 读取 ${guard.accountId} 的 Decision 事件`);
  const chain = await guard.recompute(start);
  for (const row of chain.rows) {
    console.log(
      `seq ${row.seq} decision ${row.decision} reason ${row.reason} spent ${row.spentAfter} ${row.hash}`,
    );
  }
  console.log(`重算通过。链头 ${chain.head} 序号 ${chain.stored.seq}`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
