// 用 getEvents 重算已部署账户的 Decision 哈希链，并和 audit_head 比较。
// 不部署，不打印密钥。网络必须是测试网。

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SpendGuard } from "../client/spendguard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return out;
}

async function startLedger(guard, hintedHash) {
  if (hintedHash) {
    const tx = await guard.server.getTransaction(hintedHash);
    if (tx.ledger) return Math.max(1, tx.ledger - 20);
  }
  const latest = await guard.server.getLatestLedger();
  // 超过大约 5000 个账本时，测试网 getEvents 会返回空列表。
  return Math.max(1, latest.sequence - 1_000);
}

async function main() {
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) {
    throw new Error("缺少 .env。先跑 npm run demo，或在本地写好测试网合约号。");
  }
  const env = loadEnv(envPath);
  if (env.STELLAR_NETWORK && env.STELLAR_NETWORK !== "testnet") {
    throw new Error(`STELLAR_NETWORK 必须是 testnet，当前是 ${env.STELLAR_NETWORK}`);
  }
  const recordPath = process.argv[2];
  let hinted = "";
  if (recordPath && existsSync(recordPath)) {
    const record = JSON.parse(readFileSync(recordPath, "utf8"));
    env.TOKEN_CONTRACT_ID = record.token || env.TOKEN_CONTRACT_ID;
    env.POLICY_CONTRACT_ID = record.policy || env.POLICY_CONTRACT_ID;
    env.ACCOUNT_CONTRACT_ID = record.account || env.ACCOUNT_CONTRACT_ID;
    const s1 = Array.isArray(record.payments)
      ? record.payments.find((row) => row && row.scene === "s1")
      : null;
    hinted =
      record.transactions?.deployAccount ||
      record.deployAccount ||
      record.transactions?.s1Allow ||
      s1?.hash ||
      "";
  }
  const guard = SpendGuard.fromEnv(env);
  const start = await startLedger(guard, hinted);
  console.log(`从账本 ${start} 读取 ${guard.accountId} 的 Decision 事件`);
  const chain = await guard.recompute(start);
  for (const row of chain.rows) {
    console.log(
      `seq ${row.seq} decision ${row.decision} reason ${row.reason} spent ${row.spentAfter} ${row.hash}`,
    );
  }
  console.log(`重算通过。链头 ${chain.head} 序号 ${chain.stored.seq}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
