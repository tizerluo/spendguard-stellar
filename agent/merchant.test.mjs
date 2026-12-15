// 本地商户的判定。不连测试网。
import assert from "node:assert/strict";
import test from "node:test";

import { fulfill, startMerchant } from "./merchant.mjs";
import { JOBS } from "./jobs.mjs";

const merchants = {
  A: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  B: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
};

const allow = {
  included: true,
  hash: "ab".repeat(32),
  decision: 1,
  reason: 0,
  merchant: merchants.A,
  amount: "4000000",
};

test("限额内的允许返回数据", () => {
  const quote = { merchant: merchants.A, amount: 4_000_000n, payload: { item: "限额内报价" } };
  const outcome = fulfill(quote, allow);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.paid, true);
  assert.equal(outcome.body.data.item, "限额内报价");
});

test("链上拒绝时返回 402 且没有数据", () => {
  const quote = { merchant: merchants.A, amount: 7_000_000n, payload: { item: "超预算报价" } };
  const outcome = fulfill(quote, {
    ...allow,
    hash: "cd".repeat(32),
    decision: 2,
    reason: 5,
    amount: "7000000",
  });
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.paid, false);
  assert.equal(outcome.body.data, null);
  assert.equal(outcome.body.reason, 5);
});

test("名单外商户的拒绝也是 402", () => {
  const quote = { merchant: merchants.B, amount: 1_000_000n, payload: { item: "名单外报价" } };
  const outcome = fulfill(quote, {
    included: true,
    hash: "ef".repeat(32),
    decision: 2,
    reason: 4,
    merchant: merchants.B,
    amount: "1000000",
  });
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.data, null);
});

test("允许但商户对不上时不返回数据", () => {
  const quote = { merchant: merchants.B, amount: 4_000_000n, payload: { item: "不该看到" } };
  const outcome = fulfill(quote, allow);
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.data, null);
});

test("接口只认 lookup，不认请求里自报的决策", async () => {
  const seen = [];
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    lookup: async (hash) => {
      seen.push(hash);
      return {
        included: true,
        hash,
        decision: 2,
        reason: 5,
        merchant: merchants.A,
        amount: "7000000",
      };
    },
  });
  const { port } = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        job: "over-budget",
        txHash: "11".repeat(32),
        decision: 1,
      }),
    });
    const body = await response.json();
    assert.equal(response.status, 402);
    assert.equal(body.data, null);
    assert.deepEqual(seen, ["11".repeat(32)]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
