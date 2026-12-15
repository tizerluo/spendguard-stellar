// 重算计划。不连网络，也不读取密钥。
import assert from "node:assert/strict";
import test from "node:test";

import { planRecompute } from "./recompute.mjs";

const record = {
  network: "testnet",
  rpc: "https://soroban-testnet.stellar.org",
  token: "C" + "A".repeat(55),
  policy: "C" + "B".repeat(55),
  account: "C" + "C".repeat(55),
  transactions: { deployAccount: "ab".repeat(32) },
};

test("结果文件齐全时不需要 .env 密钥", () => {
  const plan = planRecompute({ fileEnv: {}, record, processEnv: {} });
  assert.equal(plan.readOnly, true);
  assert.equal(plan.token, record.token);
  assert.equal(plan.hinted, "ab".repeat(32));
});

test("空的密钥字段也不去解码", () => {
  const plan = planRecompute({
    fileEnv: { FEE_SECRET: "", OWNER_SECRET: "", AGENT_SECRET: "" },
    record,
    processEnv: {},
  });
  assert.equal(plan.readOnly, true);
});

test("主网名字在读文件之前就拒绝", () => {
  assert.throws(
    () => planRecompute({ fileEnv: { STELLAR_NETWORK: "mainnet" }, record, processEnv: {} }),
    /拒绝启动/,
  );
});

test("没有合约号时说明缺的是合约号", () => {
  assert.throws(() => planRecompute({ fileEnv: {}, record: null, processEnv: {} }), /缺少合约号/);
});
